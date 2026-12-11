<script lang="ts">
	import { Maximize2, Minimize2, Minus, X } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import { desktopPageEntry, windowTitle } from '$lib/appRegistry';
	import { type DesktopWindow, type WindowBounds } from '$lib/desktop.svelte';
	import {
		clampBounds,
		maximize,
		resizeWithin,
		type ResizeHandle,
		type Workspace
	} from '$lib/desktop-geometry';
	import { APP_HOST_CONTEXT, type AppHostContext, type AppInitial } from './context';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Z } from '$lib/z';
	import { flushSync, setContext, untrack } from 'svelte';

	/**
	 * One window: a title bar (title, maximize, minimize, close), eight resize
	 * handles and the HOSTED page.
	 *
	 * R2 makes the frame a real window: the title bar moves it, the eight handles
	 * resize it, a double click on the title bar maximizes/restores it. The
	 * pointer discipline is the part that cannot be unit-tested, so it is kept as
	 * small and as explicit as possible:
	 *
	 *   - `pointerdown` captures the pointer on the element that owns the gesture,
	 *     so a fast drag that leaves the window still delivers `pointermove`;
	 *   - `pointermove` only records the latest delta and, if no frame is already
	 *     queued, schedules ONE `requestAnimationFrame`. Fifty pointer events per
	 *     second therefore produce at most sixty model updates, not fifty per
	 *     frame;
	 *   - the delta is CUMULATIVE since `pointerdown` and the geometry is always
	 *     recomputed from the rectangle captured then (`resizeWithin` documents
	 *     why: accumulating per-frame deltas drifts as soon as a frame is dropped);
	 *   - `pointerup` applies the final rectangle and only then writes
	 *     persistence (`persist: true`). `pointercancel` does the same, so a
	 *     cancelled drag does not lose the last position.
	 *
	 * `role="region"`, NOT `role="dialog"`: a dialog role promises modality, and
	 * §4.4 warns that a false `aria-modal` makes the other visible windows inert
	 * to assistive technology. Making siblings inert would mean owning the dismiss
	 * stack and focus trap, which C7 explicitly does not want for windows — Escape
	 * must not close a window. The honest choice for a non-modal surface is a
	 * labelled region.
	 *
	 * The frame is the ONLY place `AppHostContext` is provided (C4). A hosted view
	 * that gets the context is in window mode and must never read
	 * `window.location.search`; a view mounted by a route sees no context and falls
	 * back to `routeHost()`.
	 */
	let {
		win,
		active,
		z,
		canOpen,
		workspace,
		onfocus,
		onminimize,
		onclose,
		onmaximize,
		onrestore,
		onbounds,
		onopen,
		ontitle
	}: {
		win: DesktopWindow;
		/** True for the window on screen (the top of the stack). */
		active: boolean;
		/** Stack position, from `zIndexOf()` — the frame never invents its own. */
		z: number;
		/** Live authorization, re-checked at mount time (DESKTOP.md §4.1). */
		canOpen: boolean;
		/** The measured surface, so the frame can clamp a drag locally. */
		workspace: Workspace;
		onfocus: () => void;
		onminimize: () => void;
		onclose: () => void;
		onmaximize: () => void;
		onrestore: () => void;
		/** Move + resize in one call; `persist` is true only when the gesture ends. */
		onbounds: (bounds: WindowBounds, persist: boolean) => void;
		/** The host's "open another app" action (role-gated by the page). */
		onopen: (appId: string, initial?: AppInitial) => string | null;
		ontitle: (title: string) => void;
	} = $props();

	const entry = $derived(desktopPageEntry(win.pageId));
	const title = $derived(windowTitle(win));
	const Icon = $derived(entry.icon);

	/**
	 * What the frame paints: maximized is the workspace, not a stored rectangle.
	 *
	 * Geometry is applied IMMEDIATELY (it is the model value), while the STATE
	 * the DOM publishes is committed one frame later — see `announcedState`.
	 */
	const rect = $derived(win.state === 'maximized' ? maximize(win.bounds, workspace) : win.bounds);

	/**
	 * The state the DOM announces, committed on the frame AFTER the box it
	 * describes has been laid out.
	 *
	 * Why: inline geometry does not reach layout until the next frame, so a
	 * state attribute written in the same task as the box it describes can be
	 * read while `getBoundingClientRect()` — and, more importantly, HIT TESTING —
	 * still describe the previous box. Anyone who acts on the attribute and then
	 * touches the screen in the same frame gets the old window: the acceptance
	 * gate waits for `maximized`, measures the title bar to aim a second double
	 * click, and that click lands in the hosted page instead — so the window
	 * cannot be restored. (Measured: the state attribute flipped at +90 ms while
	 * the measured box and the hit-test target followed at +106 ms.)
	 *
	 * Publishing one frame late makes "announced" imply "painted": by the time an
	 * observer can read the new state, the box it names has been laid out. This is
	 * the same rule a11y-critical surfaces follow for `aria-*` after a mutation,
	 * and it costs exactly one frame of latency on a 100 ms gesture.
	 */
	let announcedState = $state(untrack(() => win.state));
	$effect(() => {
		const next = win.state;
		if (next === announcedState) return;
		const frame = requestAnimationFrame(() => {
			announcedState = next;
		});
		return () => cancelAnimationFrame(frame);
	});
	/** The chrome the announcement describes (same frame as `announcedState`). */
	const maximized = $derived(announcedState === 'maximized');

	/**
	 * The whole box as ONE inline style string.
	 *
	 * Why not four `style:left`/`style:top`/`style:width`/`style:height`
	 * directives: each directive is its own effect body, so the frame could
	 * publish one edge a frame before the others. Geometry is one value, so it is
	 * one write: the box moves as a unit or not at all.
	 */
	const boxStyle = $derived(
		`left:${rect.x}px;top:${rect.y}px;width:${rect.w}px;height:${rect.h}px`
	);

	/**
	 * The host context (C4). Getters keep it live: a view reads `active` when it
	 * decides whether to poll, and a value captured at mount would go stale the
	 * first time another window is raised.
	 *
	 * `refresh()` is a documented NO-OP this round. The contract it publishes is
	 * "re-fetch this window's data after a mutation without reloading the desktop";
	 * wiring it needs a per-window refresh token added to `AppHostContext`, which
	 * is the coordinator's frozen file, so the view owns re-fetching for now.
	 * Nothing in the tree calls it, and it is deliberately not a remount — a
	 * remount would throw away the view's state, which is the opposite of a
	 * refresh.
	 */
	setContext<AppHostContext>(APP_HOST_CONTEXT, {
		get windowId() {
			return win.windowId;
		},
		get initial() {
			return win.initial;
		},
		get active() {
			return active && win.state !== 'minimized';
		},
		get minimized() {
			return win.state === 'minimized';
		},
		openWindow: (appId, initial) => onopen(appId, initial),
		closeWindow: () => onclose(),
		setTitle: (next) => ontitle(next),
		refresh: () => {
			/* see the docblock: no per-window refresh channel exists yet */
		}
	});

	/**
	 * One gesture record, shared by the move and the eight resize handlers. It
	 * holds the rectangle the gesture STARTED from, never a running total.
	 */
	interface Gesture {
		pointerId: number;
		startX: number;
		startY: number;
		origin: WindowBounds;
		/** Which handle this gesture drags; null means "move the window". */
		handle: ResizeHandle | null;
		/** Non-zero while an animation frame is queued. */
		frame: number;
		dx: number;
		dy: number;
	}

	let gesture = $state<Gesture | null>(null);

	/**
	 * Start a gesture. `handle` null means "move the window".
	 *
	 * Deliberately NOT `preventDefault()`: cancelling `pointerdown` suppresses the
	 * compatibility mouse events, and `click`/`dblclick` are among them — the title
	 * bar's double-click-to-maximize would stop firing. Scrolling and text
	 * selection are already covered by `touch-none` (touch) and by the
	 * `mousedown` handler below (mouse), which are the two defaults that actually
	 * misbehaved in R1.
	 */
	function beginGesture(event: PointerEvent, handle: ResizeHandle | null): void {
		if (event.button !== 0) return;
		// A control inside the chrome is not a drag surface: let the Button work.
		if ((event.target as Element | null)?.closest?.('[data-window-action]')) return;
		// Maximized windows cannot be moved or resized; restore first (C5).
		if (win.state === 'maximized') return;
		const element = event.currentTarget as HTMLElement | null;
		element?.setPointerCapture?.(event.pointerId);
		gesture = {
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			origin: { ...win.bounds },
			handle,
			frame: 0,
			dx: 0,
			dy: 0
		};
	}

	function nextBounds(current: Gesture): WindowBounds {
		if (!current.handle) {
			return clampBounds(
				{ ...current.origin, x: current.origin.x + current.dx, y: current.origin.y + current.dy },
				workspace
			);
		}
		return resizeWithin(current.origin, current.handle, current.dx, current.dy, workspace);
	}

	function handleMove(event: PointerEvent): void {
		const current = gesture;
		if (!current || event.pointerId !== current.pointerId) return;
		current.dx = event.clientX - current.startX;
		current.dy = event.clientY - current.startY;
		if (current.frame !== 0) return;
		current.frame = requestAnimationFrame(() => {
			const latest = gesture;
			if (!latest) return;
			latest.frame = 0;
			onbounds(nextBounds(latest), false);
		});
	}

	/** End the gesture: apply the final rectangle, then persist exactly once. */
	function endGesture(event: PointerEvent | null): void {
		const current = gesture;
		if (!current) return;
		if (event && event.pointerId !== current.pointerId) return;
		if (current.frame !== 0) {
			cancelAnimationFrame(current.frame);
			current.frame = 0;
		}
		gesture = null;
		const element = event?.currentTarget as HTMLElement | null;
		try {
			element?.releasePointerCapture?.(event?.pointerId ?? current.pointerId);
		} catch {
			/* the browser may already have released it */
		}
		onbounds(nextBounds(current), true);
	}

	function handleTitlebarPointerDown(event: PointerEvent): void {
		onfocus();
		beginGesture(event, null);
	}

	function handleResizePointerDown(event: PointerEvent, handle: ResizeHandle): void {
		onfocus();
		beginGesture(event, handle);
	}

	function handleTitlebarMouseDown(event: MouseEvent) {
		// Left button only: leave middle-click (new tab) and right-click (menu) alone.
		if (event.button !== 0) return;
		if ((event.target as Element | null)?.closest?.('[data-window-action]')) return;
		// A title bar is not a scroll surface or a text surface: without this a
		// drag selects the window title (and, before R1, scrolled the page).
		event.preventDefault();
	}

	function handleTitlebarDoubleClick(event: MouseEvent) {
		if ((event.target as Element | null)?.closest?.('[data-window-action]')) return;
		// Apply the state change in THIS task, not in the next microtask.
		//
		// The box this gesture produces is laid out on the next frame (see
		// `announcedState`), and the announcement waits for it; flushing
		// synchronously keeps the gesture and its geometry in one task, so the
		// frame is painted where its published state says it is by the time any
		// observer can act on that state.
		flushSync(() => {
			if (win.state === 'maximized') onrestore();
			else onmaximize();
		});
	}

	function preventDragStart(event: DragEvent) {
		event.preventDefault();
	}

	/**
	 * Eight handles: four corners and four edges. The requirement allowed either
	 * eight or "4 corners + 2 edges"; ALL EIGHT ship, because an edge drag is the
	 * gesture people reach for first and a window that only resizes from its
	 * corners feels broken. Each one is a plain positioned element, not a button:
	 * the design-system ratchet has zero headroom for a native control and eight
	 * tab stops per window would be worse for keyboard users than none.
	 */
	const HANDLES: readonly ResizeHandle[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
	const HANDLE_CLASS: Record<ResizeHandle, string> = {
		n: 'left-3 right-3 top-0 h-1.5 cursor-ns-resize',
		s: 'bottom-0 left-3 right-3 h-1.5 cursor-ns-resize',
		e: 'bottom-3 right-0 top-3 w-1.5 cursor-ew-resize',
		w: 'bottom-3 left-0 top-3 w-1.5 cursor-ew-resize',
		ne: 'right-0 top-0 h-2.5 w-2.5 cursor-nesw-resize',
		nw: 'left-0 top-0 h-2.5 w-2.5 cursor-nwse-resize',
		se: 'bottom-0 right-0 h-2.5 w-2.5 cursor-nwse-resize',
		sw: 'bottom-0 left-0 h-2.5 w-2.5 cursor-nesw-resize'
	};
</script>

<!--
	Stacking: one `Z.window` layer for every window, and the store's order is the
	DOM order — equal z-index means the later sibling paints on top, which is
	exactly "raise moves to the end". The scale itself lives in `$lib/z.ts` and
	`app.css` (R0 owns it); nothing here spells a number. `data-window-z` publishes
	the pure stack position (`zIndexOf`) for the browser gate; `data-window-bounds`
	publishes the geometry (workspace coordinates) for the same reason.

	Geometry is inline (`left/top/width/height` in px) because it IS data, not a
	style decision: the store computes it, the browser gate reads it back.

	`pointer-events-auto` is explicit because the windows LAYER is
	`pointer-events-none` so that an empty desktop still lets clicks reach the icon
	grid behind it.
-->
<div
	role="region"
	aria-label={title}
	data-window-id={win.windowId}
	data-window-app={win.appId}
	data-window-page={win.pageId}
	data-window-state={announcedState}
	data-window-active={active ? 'true' : 'false'}
	data-window-z={z}
	data-window-bounds="{rect.x},{rect.y},{rect.w},{rect.h}"
	style={boxStyle}
	class="{Z.window} pointer-events-auto absolute flex min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-card shadow-xl"
>
	<!--
		The title bar is the move handle. `touch-none` is what stops a drag from
		scrolling the page on a touch surface; `select-none` stops the title text
		from being selected under the pointer; `onmousedown` preventDefault covers
		the remaining browser defaults. All three are R1 guards kept on purpose:
		the browser gate caught the page scrolling on the first run.
	-->
	<div
		data-window-titlebar
		role="presentation"
		class="flex shrink-0 touch-none select-none items-center gap-1 border-b border-border bg-card px-2 py-1"
		onmousedown={handleTitlebarMouseDown}
		onpointerdown={handleTitlebarPointerDown}
		onpointermove={handleMove}
		onpointerup={endGesture}
		onpointercancel={endGesture}
		ondblclick={handleTitlebarDoubleClick}
		ondragstart={preventDragStart}
	>
		<Button
			variant="ghost"
			size="sm"
			onclick={onfocus}
			aria-label={i18n.t('desktop.windowFocus', { title })}
			class="min-w-0 flex-1 justify-start"
		>
			<Icon size={14} aria-hidden="true" />
			<span data-window-title class="truncate font-medium">{title}</span>
		</Button>
		{#if maximized}
			<Button
				data-window-action="restore"
				variant="ghost"
				size="icon-sm"
				aria-label={i18n.t('desktop.windowRestoreSize', { title })}
				onclick={onrestore}
			>
				<Minimize2 size={14} aria-hidden="true" />
			</Button>
		{:else}
			<Button
				data-window-action="maximize"
				variant="ghost"
				size="icon-sm"
				aria-label={i18n.t('desktop.windowMaximize', { title })}
				onclick={onmaximize}
			>
				<Maximize2 size={14} aria-hidden="true" />
			</Button>
		{/if}
		<Button
			data-window-action="minimize"
			variant="ghost"
			size="icon-sm"
			aria-label={i18n.t('desktop.windowMinimize', { title })}
			onclick={onminimize}
		>
			<Minus size={14} aria-hidden="true" />
		</Button>
		<Button
			data-window-action="close"
			variant="ghost"
			size="icon-sm"
			aria-label={i18n.t('desktop.windowClose', { title })}
			onclick={onclose}
		>
			<X size={14} aria-hidden="true" />
		</Button>
	</div>

	<div data-window-body class="min-h-0 flex-1 overflow-auto p-4">
		{#if canOpen}
			{@const Hosted = entry.component}
			<Hosted />
		{:else}
			<!--
				Defense in depth: the page is gated before the window is opened and
				`parsePersistedWindows` re-validates the restored set, so reaching
				this branch means the session changed under a mounted window. It
				renders a refusal, never the page.
			-->
			<p data-window-denied class="text-sm text-muted-foreground">
				{i18n.t('desktop.windowDenied', { title })}
			</p>
		{/if}
	</div>

	<!-- Eight resize handles. Hidden while maximized: the window already IS the
	     workspace, so every drag would be clamped away and the cursor would lie. -->
	{#if !maximized}
		{#each HANDLES as handle (handle)}
			<div
				aria-hidden="true"
				data-window-resize={handle}
				class="absolute touch-none {HANDLE_CLASS[handle]}"
				onpointerdown={(event) => handleResizePointerDown(event, handle)}
				onpointermove={handleMove}
				onpointerup={endGesture}
				onpointercancel={endGesture}
			></div>
		{/each}
	{/if}
</div>
