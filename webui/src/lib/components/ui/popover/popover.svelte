<script lang="ts">
	import { Popover as PopoverPrimitive } from 'bits-ui';
	import type { Snippet } from 'svelte';
	import { Button, type ButtonProps } from '$lib/components/ui/button';
	import { surfaceLease, isTopSurface } from '$lib/dismiss-stack';
	import { cn } from '$lib/utils.js';
	import { Z } from '$lib/z';

	// The unified NON-MODAL popover: a floating panel anchored to a trigger.
	//
	// ## What it composes
	//
	// bits-ui's `Popover` (Root / Trigger / Content / Portal). The primitive
	// already provides every part of this that is easy to get wrong, and none of it
	// is re-implemented here:
	//
	//   - `aria-expanded` + `aria-haspopup` + `aria-controls` + the `id` the panel
	//     points back at, on the trigger element (`PopoverTriggerState.props`);
	//   - open/closed state and `onOpenChange` (the trigger element is a native
	//     button in the primitive, so Enter/Space work without a handler);
	//   - outside-press dismissal (`DismissibleLayer`, capture-phase pointerdown);
	//   - focus return: on close `FocusScope` puts focus back on the element that
	//     had it before the panel opened — the trigger — so nothing here touches
	//     `document.activeElement`;
	//   - the Escape *transport* (bits-ui's escape layer), gated below.
	//
	// What this wrapper adds is exactly the two things the primitive cannot know:
	//
	//   1. **The dismiss stack is the Escape arbiter.** `PopoverContentState`
	//      closes on Escape unless `defaultPrevented` is set, so this component
	//      refuses to close while it is not the stack's top surface. A palette, a
	//      drawer or a confirm prompt opened above the popover therefore takes the
	//      key, and the popover stays open — "Escape closes ONLY the popover" —
	//      with no second document listener and no peer-surface booleans.
	//   2. **Registration.** The popover is registered with the stack for exactly
	//      as long as it is open, and the lease is disposed from the same `$effect`
	//      cleanup, so unmounting while open cannot leave a phantom Escape owner
	//      behind (see `src/lib/ui-surfaces.test.ts`).
	//
	// ## Non-modal by construction
	//
	// No `aria-modal` is emitted (the panel is a non-modal `role="dialog"`), the
	// focus trap is off (`trapFocus={false}`: Tab must be able to leave a popover),
	// and the body scroll lock is off. A surface that must block the page is a
	// `Drawer`, not this.
	//
	// ## The trigger
	//
	// Two ways in, and both get the primitive's ARIA:
	//   - omit `trigger` and the wrapper renders a design-system `<Button>` with
	//     `triggerLabel` (falling back to `label`);
	//   - pass a `trigger` snippet and receive `props` to spread on your own
	//     `<Button>`, for an icon button or a row-shaped trigger.

	interface Props {
		/** Open state; `bind:open` for the usual pattern. */
		open?: boolean;
		/** Accessible name of the panel (and the trigger when `triggerLabel` is omitted). */
		label: string;
		/** Visible label for the built-in trigger button. */
		triggerLabel?: string;
		/** Custom trigger; receives the props the primitive needs on the element. */
		trigger?: Snippet<[Record<string, unknown>]>;
		/** Built-in trigger styling. Ignored when `trigger` is given. */
		triggerVariant?: ButtonProps['variant'];
		triggerSize?: ButtonProps['size'];
		children: Snippet;
		/** Placement relative to the trigger. */
		side?: 'top' | 'right' | 'bottom' | 'left';
		align?: 'start' | 'center' | 'end';
		sideOffset?: number;
		/** Classes on the floating panel. */
		class?: string;
		/**
		 * Dismiss-stack id. Defaults to a per-instance id so two popovers (or a
		 * popover and the shell's own surfaces) can never pop each other.
		 */
		id?: string;
		onOpenChange?: (open: boolean) => void;
	}

	const uid = $props.id();

	let {
		open = $bindable(false),
		label,
		triggerLabel,
		trigger,
		triggerVariant = 'outline',
		triggerSize = 'sm',
		children,
		side = 'bottom',
		align = 'start',
		sideOffset = 6,
		class: className,
		id = `popover-${uid}`,
		onOpenChange
	}: Props = $props();

	// Registered exactly while open; the cleanup runs on re-run AND on unmount.
	// The lease is created inside the effect for the reason documented in
	// `Drawer`: a top-level initialiser read of the `id` prop is Svelte 5's
	// `state_referenced_locally` warning, and warnings fail this project's gate.
	$effect(() => {
		const lease = surfaceLease(id, { kind: 'popover' });
		lease.sync(open);
		return () => lease.dispose();
	});

	function handleEscape(event: KeyboardEvent): void {
		// Not the owner: a surface opened above this popover keeps its Escape.
		if (!isTopSurface(id)) event.preventDefault();
	}

	function handleOpenChange(next: boolean): void {
		open = next;
		onOpenChange?.(next);
	}
</script>

<PopoverPrimitive.Root {open} onOpenChange={handleOpenChange}>
	<PopoverPrimitive.Trigger>
		{#snippet child({ props })}
			{#if trigger}
				{@render trigger(props)}
			{:else}
				<Button {...(props as ButtonProps)} variant={triggerVariant} size={triggerSize}>
					{triggerLabel ?? label}
				</Button>
			{/if}
		{/snippet}
	</PopoverPrimitive.Trigger>
	<PopoverPrimitive.Portal>
		<PopoverPrimitive.Content
			data-slot="popover-content"
			{side}
			{align}
			{sideOffset}
			{id}
			role="dialog"
			aria-label={label}
			trapFocus={false}
			preventScroll={false}
			interactOutsideBehavior="close"
			onEscapeKeydown={handleEscape}
			class={cn(
				Z.popover,
				'v3-overlay w-72 rounded-md border border-border p-3 text-sm shadow-lg outline-hidden',
				'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:zoom-out-95',
				className
			)}
		>
			{@render children()}
		</PopoverPrimitive.Content>
	</PopoverPrimitive.Portal>
</PopoverPrimitive.Root>
