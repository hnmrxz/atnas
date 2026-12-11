<script lang="ts">
	/**
	 * The files view's centred MODAL dialog (DESKTOP.md R2: New Folder, Rename,
	 * Batch rename).
	 *
	 * ## Why this file exists next to `ui/dialog`
	 *
	 * `ui/dialog` is the project's dialog primitive and this component composes
	 * exactly the same bits-ui parts it does (`Dialog.Root` / `Portal` / `Overlay`
	 * / `Content`, plus `ui/dialog`'s own `Header` / `Title` / `Description` /
	 * `Footer`). It is not a second dialog implementation: focus trap, focus
	 * restore, scroll lock, `role="dialog"` + `aria-modal="true"`, the
	 * `aria-labelledby`/`aria-describedby` wiring and the escape transport are all
	 * bits-ui's, unchanged.
	 *
	 * Two things `ui/dialog` cannot express are why the parts are composed here:
	 *
	 * 1. **The paint ORDER of the unsaved-changes prompt.** `ui/dialog` welds its
	 *    overlay to the overlay layer (`z-50`) and offers no hook for it. The shell
	 *    mounts its confirm (`ConfirmDialog`, in `+layout.svelte`) BEFORE any page,
	 *    so its portal is earlier in `<body>`; at equal z-index the later portal
	 *    wins, which would paint this dialog — and its full-viewport backdrop —
	 *    OVER the very prompt that asks "discard your changes?". The prompt would
	 *    then be visible in the DOM but unreachable with a pointer, and
	 *    `smoke-desktop.mjs` A14 clicks its Discard button with real input. Both
	 *    parts are therefore placed on the POPOVER layer (`Z.popover`): above the
	 *    desktop windows (`Z.window`) and the dock (`Z.dock`), below every shell
	 *    modal (`Z.overlay` and above). That is the same rule `ui/drawer` states in
	 *    its header — a modal is modal by role, and the layer it paints on is a
	 *    separate decision — and it is what makes the shell's confirm the topmost
	 *    surface when it is raised over this dialog.
	 *
	 * 2. **The dismiss stack and the unsaved-changes veto.** `ui/dialog` never
	 *    registers with `$lib/dismiss-stack.ts` and has no `onBeforeClose` hook.
	 *    Both are wired here exactly as `ui/drawer` wires them (lease in an
	 *    `$effect`, `isTopSurface` gate, `preventDefault` on the primitive's
	 *    clone), so Escape closes only the top surface and a vetoed close asks
	 *    instead of discarding. DESKTOP.md C7: Escape still never closes a window —
	 *    windows are not on the stack at all.
	 *
	 * Everything else is deliberately the same as `ui/dialog`: the centred card,
	 * the close button, the header/footer arrangement. A caller that does not need
	 * the veto can keep using `ui/dialog`.
	 */
	import { Dialog as DialogPrimitive } from 'bits-ui';
	import XIcon from '@lucide/svelte/icons/x';
	import type { Snippet } from 'svelte';
	import { Button } from '$lib/components/ui/button';
	import {
		DialogDescription,
		DialogFooter,
		DialogHeader,
		DialogTitle
	} from '$lib/components/ui/dialog';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { isTopSurface, surfaceLease } from '$lib/dismiss-stack';
	import { cn } from '$lib/utils.js';
	import { Z } from '$lib/z';

	interface Props {
		/** Open state; `bind:open` for the usual pattern. */
		open?: boolean;
		/** Accessible name (rendered as the heading). */
		title: string;
		/** Optional longer description, wired through `aria-describedby`. */
		description?: string;
		children: Snippet;
		/** Action row, rendered inside the card's footer. */
		footer?: Snippet;
		/** Draw the X button (default true). */
		showCloseButton?: boolean;
		/** Classes on the card itself (width/height overrides). */
		class?: string;
		/** Dismiss-stack id; per instance by default (two windows, two dialogs). */
		id?: string;
		/**
		 * Veto hook — the unsaved-changes path. Return `false` to keep the dialog
		 * open. Called from EVERY close path (Escape, an outside press, the X
		 * button, `onOpenChange(false)`), which is what makes Escape ask instead of
		 * discarding silently.
		 */
		onBeforeClose?: () => boolean;
		/** Called once the dialog is allowed to close (or toggles open). */
		onOpenChange?: (open: boolean) => void;
	}

	const uid = $props.id();

	/**
	 * bits-ui's `Portal` mounts into a real DOM element, so on the server it
	 * renders nothing; `disabled` makes it a pass-through there. Same trick as
	 * `ui/drawer`, for the same reason (the route page is rendered by
	 * `svelte/server` in the test suite).
	 */
	const canPortal = typeof document !== 'undefined';

	let {
		open = $bindable(false),
		title,
		description,
		children,
		footer,
		showCloseButton = true,
		class: className,
		id = `files-dialog-${uid}`,
		onBeforeClose,
		onOpenChange
	}: Props = $props();

	// Registered exactly while open, disposed from the same effect's cleanup (so
	// unmounting while open cannot leave a phantom Escape owner). The lease lives
	// inside the effect because reading the `id` prop at initialiser level is
	// Svelte 5's `state_referenced_locally` warning — and this project treats
	// warnings as failures (see `ui/drawer`).
	$effect(() => {
		const lease = surfaceLease(id, { kind: 'dialog' });
		lease.sync(open);
		return () => lease.dispose();
	});

	/** Everyone asks; only an explicit veto says no. */
	function allowedToClose(): boolean {
		return onBeforeClose?.() !== false;
	}

	function close(): void {
		open = false;
		onOpenChange?.(false);
	}

	/** The X button and any programmatic close. */
	function attemptClose(): void {
		if (!allowedToClose()) return;
		close();
	}

	function handleEscape(event: KeyboardEvent): void {
		// Not the Escape owner: a surface opened above this one takes the key.
		if (!isTopSurface(id)) {
			event.preventDefault();
			return;
		}
		if (!allowedToClose()) event.preventDefault();
	}

	function handleInteractOutside(event: PointerEvent): void {
		// Only VETO here: when the close is allowed the primitive performs it, so
		// the close has exactly one implementation and `onOpenChange` fires once.
		if (!allowedToClose()) event.preventDefault();
	}

	function handleOpenChange(next: boolean): void {
		// bits-ui's own close paths (the overlay press, a programmatic close) land
		// here. The handlers above already preventDefault'ed a vetoed close, so
		// reaching this with `next === false` and a veto means something else asked
		// to close behind the surface's back: restore the state rather than losing
		// the operator's work silently.
		if (!next && !allowedToClose()) {
			open = true;
			return;
		}
		open = next;
		onOpenChange?.(next);
	}
</script>

<DialogPrimitive.Root {open} onOpenChange={handleOpenChange}>
	<DialogPrimitive.Portal disabled={!canPortal}>
		<!-- Both parts on the POPOVER layer: see the header (the shell's confirm is
		     an overlay-layer surface and must stay the topmost modal). -->
		<DialogPrimitive.Overlay
			data-slot="dialog-overlay"
			class={cn(
				Z.popover,
				'fixed inset-0 bg-black/50 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0'
			)}
		/>
		<DialogPrimitive.Content
			data-slot="dialog-content"
			onEscapeKeydown={handleEscape}
			onInteractOutside={handleInteractOutside}
			class={cn(
				Z.popover,
				'bg-background data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 fixed top-[50%] left-[50%] grid w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 rounded-lg border p-6 shadow-lg duration-200 sm:max-w-lg',
				className
			)}
		>
			<DialogHeader>
				<DialogTitle>{title}</DialogTitle>
				{#if description}
					<DialogDescription>{description}</DialogDescription>
				{/if}
			</DialogHeader>
			{@render children()}
			{#if footer}
				<DialogFooter>{@render footer()}</DialogFooter>
			{/if}
			{#if showCloseButton}
				<Button
					variant="ghost"
					size="icon-sm"
					class="absolute end-4 top-4 opacity-70 hover:opacity-100"
					aria-label={i18n.t('common.close')}
					onclick={attemptClose}
				>
					<XIcon class="size-4" aria-hidden="true" />
				</Button>
			{/if}
		</DialogPrimitive.Content>
	</DialogPrimitive.Portal>
</DialogPrimitive.Root>
