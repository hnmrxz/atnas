<script lang="ts">
	import { Dialog as DialogPrimitive } from 'bits-ui';
	import XIcon from '@lucide/svelte/icons/x';
	import type { Snippet } from 'svelte';
	import { Button } from '$lib/components/ui/button';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { isTopSurface, surfaceLease } from '$lib/dismiss-stack';
	import { cn } from '$lib/utils.js';
	import { Z } from '$lib/z';

	// The unified drawer: a MODAL panel anchored to an edge of the viewport.
	//
	// ## What it composes (and what it deliberately does NOT re-implement)
	//
	// bits-ui has no `Drawer`. This is the SAME primitive `ui/dialog/*` wraps —
	// bits-ui's `Dialog` (Root/Portal/Overlay/Content/Title/Description) — laid out
	// as an edge panel instead of a centred card. It is not a second dialog
	// implementation, so it inherits, rather than re-writes:
	//
	//   - the focus trap (`trapFocus` → FocusScope: Tab cycles inside the panel and
	//     focus cannot escape into the page behind it);
	//   - focus restore on close (FocusScope returns focus to the element that had
	//     it before the panel opened — the control that opened the drawer);
	//   - the body scroll lock (`ScrollLock`);
	//   - `role="dialog"` + `aria-modal="true"` + the `aria-labelledby` /
	//     `aria-describedby` wiring from `Dialog.Title` / `Dialog.Description`;
	//   - Escape *transport* (bits-ui's escape layer), which this component gates
	//     on the dismiss stack instead of letting the layer decide.
	//
	// `ui/dialog`'s own `Content` is a centred card (`top-[50%] left-[50%]
	// translate-[-50%]`); restyling it into an edge panel through `class` does not
	// work — tailwind-merge cannot know `top-[50%]` conflicts with `inset-y-0`, so
	// both survive. Composing the primitive directly is the honest option; the
	// alternative is a second, divergent copy of the a11y plumbing.
	//
	// ## Modal only — on purpose
	//
	// `Dialog.Content` hard-codes `aria-modal="true"` and it is merged *after* the
	// caller's props, so a `modal={false}` variant would have to override the
	// primitive's own accessibility output from a `child` snippet. DESKTOP.md §4.4
	// forbids `aria-modal="true"` on anything that is not really modal, and a
	// non-modal side panel is what `ui/popover` is for. So this family is modal by
	// construction and the attribute is never a lie. The two requirements that
	// actually matter for a non-modal surface — Escape owned by the stack, and
	// focus returned to the trigger — are met by `Popover`, which is non-modal.
	//
	// ## Escape
	//
	// `$lib/dismiss-stack.ts` is the ONE arbiter. This panel only closes on Escape
	// while it is the stack's top surface; when a palette, a confirm prompt or
	// another drawer opened above it, the key is not this panel's to take. The gate
	// is `preventDefault()` on bits-ui's cloned escape event, which is exactly how
	// that primitive suppresses its own close — so there is no second document
	// listener and no pairwise `if (otherOpen) return` guard anywhere.
	//
	// ## Registration (the leak this prevents)
	//
	// Registered for exactly as long as `open` is true, through `surfaceLease`.
	// The lease is disposed from the same `$effect`'s cleanup, so unmounting while
	// open (session reset, navigation, a window closing) cannot leave a phantom
	// owner on top of the stack — which would swallow Escape forever. See
	// `src/lib/ui-surfaces.test.ts`.
	//
	// ## `side`
	//
	// `right` (default) and `left` are true drawers. `full` covers the viewport and
	// exists for surfaces that must be full-bleed viewers rather than panels (the
	// photo lightbox is the reference consumer): they are still modal surfaces with
	// the same focus/scroll/Escape contract, so they belong to this family rather
	// than to a fourth hand-rolled `fixed inset-0` overlay. `bottom` is the phone
	// bottom sheet (R2.1-07): content-sized, docked to the bottom edge, with
	// `env(safe-area-inset-bottom)` padding so its last row clears the home
	// indicator. It is the same modal — a thumb cannot reach a top-right X on a
	// 6-inch screen, so the sheet's trigger is at the bottom and its panel is too.

	interface Props {
		/** Open state; `bind:open` for the usual pattern. */
		open?: boolean;
		/** Edge the panel is anchored to. `full` covers the viewport, `bottom` is the phone sheet. */
		side?: 'right' | 'left' | 'full' | 'bottom';
		/** Accessible name. Rendered as the panel heading, or screen-reader only. */
		title: string;
		/** Optional longer description, wired through `aria-describedby`. */
		description?: string;
		children: Snippet;
		/** Sticky footer inside the panel (action row). */
		footer?: Snippet;
		/** Draw the header row (heading + X). `false` = name stays, chrome goes. */
		showHeader?: boolean;
		/** Draw the X button in the header (default true). */
		showCloseButton?: boolean;
		/**
		 * Dismiss-stack id. Defaults to a per-instance id: the shell already owns
		 * the literal `'drawer'` for its mobile sidebar, so a shared id would make
		 * one Escape close both.
		 */
		id?: string;
		/** Classes on the panel itself. */
		class?: string;
		/** Classes on the backdrop (a full-bleed viewer usually wants a darker one). */
		overlayClass?: string;
		/** Classes on the scrollable body region. */
		bodyClass?: string;
		/** Called once the panel is allowed to close. */
		onOpenChange?: (open: boolean) => void;
		/**
		 * Veto hook — the unsaved-changes path. Return `false` to keep the panel
		 * open. Called from EVERY close path (Escape, outside press, the X button,
		 * `onOpenChange(false)`), which is what makes Escape ask instead of
		 * discarding silently.
		 */
		onBeforeClose?: () => boolean;
	}

	const uid = $props.id();

	/**
	 * `bits-ui`'s `Portal` mounts into a real DOM element, so on the server it
	 * renders nothing at all. Two of this component's consumers are rendered by
	 * `svelte/server` in the test suite (`PathPicker`, `PhotoLightbox`), so the
	 * panel would vanish from the SSR output — and a prerendered page would ship an
	 * empty dialog. Without a document we therefore render inline (`disabled` makes
	 * the portal a pass-through); in the browser it always portals to `<body>`,
	 * which is what puts the panel above every desktop window (see `Z`).
	 */
	const canPortal = typeof document !== 'undefined';

	let {
		open = $bindable(false),
		side = 'right',
		title,
		description,
		children,
		footer,
		showHeader = true,
		showCloseButton = true,
		id = `drawer-${uid}`,
		class: className,
		overlayClass,
		bodyClass,
		onOpenChange,
		onBeforeClose
	}: Props = $props();

	// One registration for the surface's whole life. The effect re-runs when
	// `open` changes and its cleanup runs both before a re-run and on unmount, so
	// "registered exactly while open" holds at every edge, teardown included.
	//
	// The lease is created INSIDE the effect on purpose: reading the `id` prop at
	// the top level of an initialiser is Svelte 5's `state_referenced_locally`
	// warning ("this reference only captures the initial value"), and this project
	// treats warnings as failures. Inside an effect the read is tracked, and a
	// lease that is re-created per run is exactly as correct as one that survives
	// (dispose is idempotent and popSurface is id-addressed).
	$effect(() => {
		const lease = surfaceLease(id, { kind: 'drawer' });
		lease.sync(open);
		return () => lease.dispose();
	});

	const SIDE: Record<NonNullable<Props['side']>, string> = {
		right: 'inset-y-0 right-0 h-full w-full max-w-md border-l',
		left: 'inset-y-0 left-0 h-full w-full max-w-md border-r',
		full: 'inset-0 h-full w-full max-w-none border-0',
		// The phone bottom sheet (R2.1-07). Height is content-sized up to the
		// safe-area-aware cap, so a short list is not a full-screen panel and a long
		// one scrolls inside the same focus/scroll lock as every other drawer.
		bottom:
			'inset-x-0 bottom-0 max-h-[85dvh] w-full max-w-none rounded-t-2xl border-t pb-[env(safe-area-inset-bottom)]'
	};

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
		// The backdrop is a close target (the old PathPicker/lightbox behaviour).
		// Only VETO here: when the close is allowed, the primitive performs it, so
		// the close has exactly one implementation and `onOpenChange` fires once.
		if (!allowedToClose()) event.preventDefault();
	}

	function handleOpenChange(next: boolean): void {
		// bits-ui's own close paths (its `Close`, a programmatic close, the flows
		// above) all land here. `handleEscape`/`handleInteractOutside` already
		// preventDefault'ed a vetoed close, so reaching this with `next === false`
		// and a veto means something else asked to close behind the surface's back:
		// restore the state rather than losing unsaved work silently.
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
		<DialogPrimitive.Overlay
			data-slot="drawer-overlay"
			class={cn(
				Z.overlay,
				'fixed inset-0 bg-black/50 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
				overlayClass
			)}
		/>
		<DialogPrimitive.Content
			data-slot="drawer-content"
			data-drawer-side={side}
			onEscapeKeydown={handleEscape}
			onInteractOutside={handleInteractOutside}
			class={cn(
				Z.overlay,
				'fixed flex flex-col bg-card shadow-xl',
				'data-[state=open]:animate-in data-[state=closed]:animate-out',
				side === 'right' &&
					'data-[state=open]:slide-in-from-right data-[state=closed]:slide-out-to-right',
				side === 'left' &&
					'data-[state=open]:slide-in-from-left data-[state=closed]:slide-out-to-left',
				side === 'bottom' &&
					'data-[state=open]:slide-in-from-bottom data-[state=closed]:slide-out-to-bottom',
				side === 'full' && 'data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0',
				SIDE[side],
				className
			)}
		>
			{#if showHeader}
				<div
					class="flex shrink-0 items-start justify-between gap-3 border-b border-border px-4 py-3"
				>
					<div class="min-w-0">
						<DialogPrimitive.Title class="truncate text-base font-semibold">
							{title}
						</DialogPrimitive.Title>
						{#if description}
							<DialogPrimitive.Description class="mt-1 text-xs text-muted-foreground">
								{description}
							</DialogPrimitive.Description>
						{/if}
					</div>
					{#if showCloseButton}
						<Button
							variant="ghost"
							size="icon-sm"
							data-drawer-close
							aria-label={i18n.t('common.close')}
							onclick={attemptClose}
						>
							<XIcon class="size-4" aria-hidden="true" />
						</Button>
					{/if}
				</div>
			{:else}
				<!-- The consumer draws its own chrome (the lightbox's toolbar), but the
				     dialog still needs an accessible name: a nameless `role="dialog"` is
				     announced as "dialog" with no subject. -->
				<DialogPrimitive.Title class="sr-only">{title}</DialogPrimitive.Title>
				{#if description}
					<DialogPrimitive.Description class="sr-only">{description}</DialogPrimitive.Description>
				{/if}
			{/if}
			<div class={cn('min-h-0 flex-1 overflow-y-auto px-4 py-3', bodyClass)}>
				{@render children()}
			</div>
			{#if footer}
				<div
					class="flex shrink-0 flex-col-reverse gap-2 border-t border-border px-4 py-3 sm:flex-row sm:justify-end"
				>
					{@render footer()}
				</div>
			{/if}
		</DialogPrimitive.Content>
	</DialogPrimitive.Portal>
</DialogPrimitive.Root>
