<script lang="ts">
	import { ContextMenu as ContextMenuPrimitive } from 'bits-ui';
	import type { Snippet } from 'svelte';
	import { Button } from '$lib/components/ui/button';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { isTopSurface, surfaceLease } from '$lib/dismiss-stack';
	import { cn } from '$lib/utils.js';
	import { Z } from '$lib/z';
	import type { ContextMenuEntry, ContextMenuPick } from './types';
	import { longPress } from './long-press';

	// The unified context menu: `role="menu"` for a region, opened by right-click
	// OR by the keyboard.
	//
	// ## Composition: bits-ui's `ContextMenu`
	//
	// Re-implementing this by hand is what the review counted 26 times. bits-ui's
	// primitive supplies, and this wrapper does not duplicate:
	//
	//   - `role="menu"` on the panel and `role="menuitem"` per entry;
	//   - roving focus with ArrowUp/ArrowDown (wrapping), Home/End and type-ahead
	//     (`use-arrow-navigation`), with `tabindex="-1"` entries so the menu is one
	//     tab stop rather than one per entry;
	//   - `aria-disabled` + `data-disabled` for a refused entry (focusable on
	//     purpose — see `types.ts`);
	//   - viewport clamping, so a menu opened near the bottom edge does not hide
	//     its own last entry;
	//   - Escape *transport* and outside-press dismissal, both gated below.
	//
	// ## Keyboard opening (ContextMenu key / Shift+F10)
	//
	// Browsers fire a `contextmenu` event for the dedicated ContextMenu key and for
	// Shift+F10, but the synthetic event carries coordinates `0,0`, which would
	// open the panel in the top-left corner. The trigger's keydown handler therefore
	// synthesises a `contextmenu` event positioned on the focused row and lets the
	// primitive open it. That is the whole keyboard support — everything after the
	// open is the primitive's.
	//
	// ## Touch opening (press and hold)
	//
	// A finger has neither a right button nor a ContextMenu key, so the trigger
	// also runs `use:longPress` (`./long-press.ts`), which fires the same
	// `contextmenu` event at the press point after a 500 ms hold. The gesture does
	// not own the panel, its focus loop or its Escape handling — it produces one
	// event on the one open path this primitive already had.
	//
	// ## Escape and registration
	//
	// The dismiss stack is the ONE arbiter: the panel only closes on Escape while
	// it is the stack's top surface (`preventDefault()` on bits-ui's cloned event
	// is how that primitive declines to close), and it is registered for exactly as
	// long as it is open. The lease is disposed from the same `$effect` cleanup, so
	// unmounting with the menu open cannot leave a phantom Escape owner behind.
	//
	// ## When to use this and when not
	//
	// This is the primitive for NEW call sites. It supersedes the ad-hoc menus by
	// offering the same conventions (typed entries, `aria-disabled` + inline
	// reason) without a hand-written focus loop. `FileContextMenu.svelte` is the
	// older implementation and still owns the Files page this round; migrating it
	// is a separate change because that page also owns the *rendering* of the
	// position (the files menu is opened by a pointer position, not by a trigger
	// region).

	interface Props {
		/** Open state; `bind:open` when the caller wants to drive it. */
		open?: boolean;
		/** i18n-independent accessible name — the row(s) this menu acts on. */
		label: string;
		items: readonly ContextMenuEntry[];
		/** Called with the picked entry's `id`; never called for a refused entry. */
		onPick: ContextMenuPick;
		/** The region that responds to right-click / Shift+F10. */
		children: Snippet;
		/**
		 * Dismiss-stack id. Defaults to a per-instance id so two menus (or a menu and
		 * a shell surface) can never pop each other.
		 */
		id?: string;
		/** Classes on the panel. */
		class?: string;
		onOpenChange?: (open: boolean) => void;
		/**
		 * Open on a press-and-hold as well (the touch path). On by default: a
		 * context menu that only a mouse or a keyboard can open is unreachable on a
		 * phone, and this wrapper is the primitive every touch surface uses. The
		 * gesture itself lives in `./long-press.ts`; it fires the SAME `contextmenu`
		 * event these two paths do, so the panel keeps its single open path.
		 */
		longPress?: boolean;
	}

	const uid = $props.id();

	let {
		open = $bindable(false),
		label,
		items,
		onPick,
		children,
		id = `context-menu-${uid}`,
		class: className,
		onOpenChange,
		longPress: longPressEnabled = true
	}: Props = $props();

	// Registered exactly while open; the cleanup runs on re-run AND on unmount.
	// The lease is created inside the effect for the reason documented in `Drawer`:
	// a top-level initialiser read of the `id` prop is Svelte 5's
	// `state_referenced_locally` warning, and warnings fail this project's gate.
	$effect(() => {
		const lease = surfaceLease(id, { kind: 'context-menu' });
		lease.sync(open);
		return () => lease.dispose();
	});

	function handleOpenChange(next: boolean): void {
		open = next;
		onOpenChange?.(next);
	}

	function handleEscape(event: KeyboardEvent): void {
		// Not the owner: a surface opened above this menu keeps its Escape.
		if (!isTopSurface(id)) event.preventDefault();
	}

	/**
	 * The ContextMenu key and Shift+F10 open the menu at the focused row.
	 *
	 * `event.target` (not `currentTarget`) is the row that has focus: the trigger
	 * region wraps a whole list, and a menu anchored to the list's top-left corner
	 * would point at the wrong row.
	 */
	function handleTriggerKeydown(event: KeyboardEvent): void {
		if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
		event.preventDefault();
		const target = event.target;
		const anchor = target instanceof Element ? target : event.currentTarget;
		if (!(anchor instanceof Element)) return;
		const rect = anchor.getBoundingClientRect();
		anchor.dispatchEvent(
			new MouseEvent('contextmenu', {
				bubbles: true,
				cancelable: true,
				clientX: rect.left + Math.min(16, Math.max(0, rect.width / 2)),
				clientY: rect.top + Math.min(16, Math.max(0, rect.height / 2))
			})
		);
	}

	function pick(entry: ContextMenuEntry): void {
		if (entry.enabled === false) return;
		onPick(entry.id);
	}
</script>

<ContextMenuPrimitive.Root {open} onOpenChange={handleOpenChange}>
	<ContextMenuPrimitive.Trigger>
		{#snippet child({ props })}
			<div {...props} onkeydown={handleTriggerKeydown} use:longPress={{ enabled: longPressEnabled }}>
				{@render children()}
			</div>
		{/snippet}
	</ContextMenuPrimitive.Trigger>
	<ContextMenuPrimitive.Portal>
		<!-- `preventScroll` off: a menu is not a modal, and locking the page for a
		     right-click would strand a scrolled row. -->
		<ContextMenuPrimitive.Content
			data-slot="context-menu-content"
			{id}
			preventScroll={false}
			aria-label={label}
			onEscapeKeydown={handleEscape}
			class={cn(
				Z.popover,
				'v3-overlay min-w-48 rounded-md border border-border py-1 shadow-lg outline-hidden',
				'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
				className
			)}
		>
			{#each items as entry (entry.id)}
				{@const Icon = entry.icon}
				<ContextMenuPrimitive.Item
					disabled={entry.enabled === false}
					onSelect={() => pick(entry)}
				>
					{#snippet child({ props })}
						<Button
							{...props}
							variant="ghost"
							size="sm"
							class="h-8 w-full justify-start gap-2 rounded-none px-2.5 text-xs font-normal {entry.enabled ===
							false
								? 'text-muted-foreground'
								: entry.danger
									? 'text-destructive-foreground'
									: ''}"
						>
							{#if Icon}
								<Icon class="size-3.5 shrink-0" aria-hidden="true" />
							{/if}
							<span class="min-w-0 flex-1 truncate text-left">{i18n.t(entry.labelKey)}</span>
							{#if entry.enabled === false && entry.reasonKey}
								<!-- The reason lives in the entry, not in a tooltip: a keyboard user
								     must be able to read why the action is refused. -->
								<span class="shrink-0 whitespace-nowrap text-xs opacity-80">
									{i18n.t(entry.reasonKey)}
								</span>
							{/if}
						</Button>
					{/snippet}
				</ContextMenuPrimitive.Item>
			{/each}
		</ContextMenuPrimitive.Content>
	</ContextMenuPrimitive.Portal>
</ContextMenuPrimitive.Root>
