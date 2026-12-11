<script lang="ts">
	import { onMount } from 'svelte';
	import { Button } from '$lib/components/ui/button';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { isMenuNavKey } from '$lib/menu-nav';
	import {
		MENU_WIDTH,
		clampMenuPosition,
		menuHeight,
		nextMenuFocusIndex,
		type ContextMenuItem,
		type FileMenuActionId
	} from '$lib/files-context-menu';
	import {
		Archive,
		Copy,
		Download,
		FolderInput,
		FolderOpen,
		Info,
		PackageOpen,
		Pencil,
		ShieldCheck,
		Share2,
		Trash2
	} from '@lucide/svelte';
	import type { Component } from 'svelte';

	// Context menu for a Files row (list and grid).
	//
	// Accessibility model — the same one the shell's top-bar menus use:
	// a non-modal `role="menu"` labelled by the row it belongs to, entries as
	// `role="menuitem"` reached with ArrowUp/ArrowDown (wrapping), Home/End,
	// Escape closing and returning focus to where it was opened, Tab leaving
	// rather than being trapped. Entries are `tabindex="-1"`: a menu is one tab
	// stop, not one per entry.
	//
	// What differs from a menu button: this panel is opened by a pointer
	// position, so it is positioned at the click and clamped into the viewport
	// (a menu that opens past the bottom edge hides its own last entry). It is
	// non-modal, so it closes on anything that would move the world under it —
	// outside press, window blur, scroll, resize — instead of floating over a
	// listing it no longer describes.
	//
	// An unavailable entry keeps `role="menuitem"` and is focusable with
	// `aria-disabled="true"` rather than the native `disabled` attribute: the
	// reason next to it is the useful part, and a natively disabled element is
	// skipped by the keyboard exactly when it has something to say.

	interface Props {
		/** Viewport coordinates of the press, and used as the focus origin. */
		x: number;
		y: number;
		items: ContextMenuItem[];
		/** Accessible name of the menu: the row(s) it acts on. */
		label: string;
		onPick: (id: FileMenuActionId) => void;
		onClose: () => void;
	}

	let { x, y, items, label, onPick, onClose }: Props = $props();

	const ICONS: Record<FileMenuActionId, Component> = {
		open: FolderOpen,
		download: Download,
		properties: Info,
		rename: Pencil,
		batchRename: Pencil,
		copy: Copy,
		move: FolderInput,
		compress: Archive,
		extract: PackageOpen,
		share: Share2,
		permissions: ShieldCheck,
		delete: Trash2
	};

	let panel = $state<HTMLDivElement | null>(null);
	/** -1 = the panel itself holds focus, before the first arrow key. */
	let focused = $state(-1);

	// Position is computed once from the press point; the panel does not track
	// the pointer afterwards (moving the window closes it instead).
	const placement = $derived(
		clampMenuPosition({
			x,
			y,
			width: MENU_WIDTH,
			height: menuHeight(items.length),
			viewportWidth: typeof window === 'undefined' ? 0 : window.innerWidth,
			viewportHeight: typeof window === 'undefined' ? 0 : window.innerHeight
		})
	);

	function entryElements(): HTMLElement[] {
		if (!panel) return [];
		return Array.from(panel.querySelectorAll<HTMLElement>('[role="menuitem"]'));
	}

	function moveFocus(key: string): void {
		if (!isMenuNavKey(key)) return;
		const next = nextMenuFocusIndex(focused, items, key);
		if (next < 0) return;
		focused = next;
		entryElements()[next]?.focus();
	}

	function onPanelKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			onClose();
			return;
		}
		// Tab is not a menu-navigation key: it leaves the menu (and closing is
		// what every desktop menu does), rather than trapping focus in a
		// non-modal popover.
		if (event.key === 'Tab') {
			onClose();
			return;
		}
		if (!isMenuNavKey(event.key)) return;
		event.preventDefault();
		moveFocus(event.key);
	}

	function pick(item: ContextMenuItem) {
		if (!item.enabled) return;
		onPick(item.id);
	}

	onMount(() => {
		// The panel takes focus so Escape and the arrow keys work immediately
		// after a right-click, without highlighting an entry the pointer is not
		// over. It does not enter the Tab sequence.
		panel?.focus({ preventScroll: true });

		// One capture-phase listener for the whole document: a press anywhere
		// outside closes the menu, including on another row (whose own
		// `contextmenu` then opens the menu for that row).
		const onPointerDown = (event: Event) => {
			if (panel && event.target instanceof Node && panel.contains(event.target)) return;
			onClose();
		};
		const onScroll = () => onClose();
		const onResize = () => onClose();
		const onBlur = () => onClose();

		document.addEventListener('pointerdown', onPointerDown, true);
		// Scroll does not bubble; capture reaches the scrolling ancestor.
		window.addEventListener('scroll', onScroll, true);
		window.addEventListener('resize', onResize);
		window.addEventListener('blur', onBlur);
		return () => {
			document.removeEventListener('pointerdown', onPointerDown, true);
			window.removeEventListener('scroll', onScroll, true);
			window.removeEventListener('resize', onResize);
			window.removeEventListener('blur', onBlur);
		};
	});
</script>

<!-- `role="menu"` + tabindex="-1": focusable programmatically, never a tab stop. -->
<div
	bind:this={panel}
	class="fixed z-[60] rounded-md border border-border bg-card py-1 shadow-lg"
	style="left: {placement.left}px; top: {placement.top}px; width: {MENU_WIDTH}px;"
	role="menu"
	aria-label={label}
	tabindex="-1"
	onkeydown={onPanelKeydown}>
	{#each items as item, index (item.id)}
		{@const Icon = ICONS[item.id]}
		<Button
			variant="ghost"
			size="sm"
			class="h-8 w-full justify-start gap-2 rounded-none px-2.5 text-xs font-normal {item.enabled
				? ''
				: 'text-muted-foreground/60'}"
			role="menuitem"
			tabindex={-1}
			aria-disabled={item.enabled ? undefined : 'true'}
			data-menu-index={index}
			onclick={() => pick(item)}>
			<Icon class="size-3.5 shrink-0" />
			<span class="min-w-0 flex-1 truncate text-left">{i18n.t(item.labelKey)}</span>
			{#if !item.enabled && item.reasonKey}
				<!-- The reason lives in the entry, not in a tooltip: a keyboard user
				     must be able to read why the action is refused. -->
				<span class="shrink-0 whitespace-nowrap text-xs opacity-80">{i18n.t(item.reasonKey)}</span>
			{/if}
		</Button>
	{/each}
</div>
