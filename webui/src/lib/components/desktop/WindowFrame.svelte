<script lang="ts">
	import { Maximize2, Minimize2, Minus, Pin, X, ChevronLeft } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import ContextMenu from '$lib/components/ui/context-menu/context-menu.svelte';
	import { desktopPageEntry, windowTitle } from '$lib/appRegistry';
import { appTileStyle } from '$lib/desktop-tones';
	import DomainGlyph from '$lib/components/DomainGlyph.svelte';
	import { type DesktopWindow, type WindowBounds } from '$lib/desktop.svelte';
	import {
		clampBounds,
		clampMoveBounds,
		maximize,
		resizeWithin,
		snapEdgeAt,
		type ResizeHandle,
		type SnapEdge,
		type Workspace
	} from '$lib/desktop-geometry';
	import { APP_HOST_CONTEXT, type AppHostContext, type AppInitial } from './context';
	import { desktopPreferences } from './preferences.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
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
	 *
	 * ## R2.1-03: chrome, active state, motion, and the overlay escape
	 *
	 * - **One chrome.** Every window uses the same title-bar height, radius,
	 *   border and shadow; the active window is distinguished by SHAPE as well as
	 *   colour: a 2px accent strip across the top edge, a taller visual weight
	 *   (stronger shadow, stronger border) and full-strength title text while an
	 *   inactive window's title is muted. `data-window-active` is unchanged — the
	 *   acceptance gate reads it — and the accent strip is an ADDED attribute.
	 *
	 * - **NO z-index on the frame.** This is the R2 review's defect 4.4 fix. A
	 *   `z-index` on a positioned element creates a stacking context, so an
	 *   in-page modal rendered INSIDE a window (a `fixed inset-0` overlay on the
	 *   page's own overlay tier — the shape the Files page uses) was capped at
	 *   `--z-window` (10): another window at the same level, later in DOM order,
	 *   painted over it, and the dock (30) painted over it too. Windows are painted
	 *   in DOM order — which IS the store's stack order (`order` is the array index,
	 *   C1 invariant 3), so removing the context changes nothing about which window
	 *   is on top, while an overlay opened from a window now participates in the
	 *   root stacking context and therefore sits above every window and above the
	 *   dock. The published `data-window-z` still carries the pure stack position
	 *   for the gate.
	 *
	 * - **Motion.** Mount plays `desktop-window-enter`; a maximize/restore adds
	 *   `desktop-geometry` for the duration of the animation and then removes it,
	 *   because a drag that animated `left/top` would make the published
	 *   `data-window-bounds` disagree with the measured rectangle. Close and
	 *   minimize cannot animate here — the frame is UNMOUNTED by the host on
	 *   purpose (§4.7: minimizing suspends the page) — so the host paints the exit
	 *   (see `DesktopShell.svelte`'s ghosts) and this file only owns what happens
	 *   while it exists.
	 */
	let {
		win,
		active,
		z,
		canOpen,
		workspace,
		/**
		 * The rectangle this frame must paint, when the LAYOUT decides it instead of
		 * the operator (R2.1-07). `null`/absent = the desktop's floating behaviour:
		 * the frame reads `win.bounds`/`maximize()` and owns its gestures. A value =
		 * a tiled slot (tablet) or the work area (phone), and the frame draws no
		 * drag, no resize handles and no double-click-to-maximize — free-form
		 * geometry is a mouse affordance, and a finger cannot aim it.
		 */
		rect: fixedRect = null,
		/** Phone presentation: full-bleed app chrome (back + close, no window controls). */
		appMode = false,
		/** The back affordance in app mode; defaults to closing this app. */
		onback,
		onfocus,
		onminimize,
		onclose,
		onmaximize,
		onrestore,
		onbounds,
		onsnap,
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
		rect?: WindowBounds | null;
		appMode?: boolean;
		onback?: () => void;
		onfocus: () => void;
		onminimize: () => void;
		onclose: () => void;
		onmaximize: () => void;
		onrestore: () => void;
		/**
		 * Snap to a half (or to the full workspace). Called when a *move* gesture
		 * ends within `snapEdgeAt`'s threshold of a screen edge; the frame then
		 * leaves the final rectangle to the caller, because the snap is a layout
		 * decision (`snapWindow`), not a drag result.
		 */
		onsnap?: (edge: SnapEdge) => void;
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
	 * What this frame IS, published as `data-window-presentation`:
	 *   floating  a free rectangle the operator moves/resizes (desktop)
	 *   tiled     a slot of the work area, chosen by the layout (tablet)
	 *   app       the one app on screen, full-bleed (phone)
	 * Only `floating` gets gestures. The browser gate reads the attribute.
	 */
	const presented = $derived(appMode ? 'app' : fixedRect ? 'tiled' : 'floating');
	const freeGeometry = $derived(presented === 'floating');

	/**
	 * What the frame paints: a layout rectangle when the layout owns it, otherwise
	 * maximized = the workspace, otherwise the stored rectangle.
	 *
	 * Geometry is applied IMMEDIATELY (it is the model value), while the STATE
	 * the DOM publishes is committed one frame later — see `announcedState`.
	 */
	const rect = $derived(
		fixedRect ?? (win.state === 'maximized' ? maximize(win.bounds, workspace) : win.bounds)
	);

	/**
	 * `true` while a maximize/restore geometry transition is in flight.
	 *
	 * Drives `desktop-geometry` (a CSS transition on the four edges). It is cleared
	 * by the same effect that commits `announcedState`, and defensively when a drag
	 * starts, so a pointer gesture can never inherit a transition.
	 */
	let animatingGeometry = $state(false);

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
	 * observer can read the new state, the box it names has been laid out. With a
	 * geometry transition the same rule means "wait for the box to SETTLE": the
	 * commit is deferred to the transition's own duration (a 200 ms timer that is
	 * longer than the 150 ms transition), so a reader never measures a
	 * half-animated rectangle against a state that claims it is final. Reduced
	 * motion removes the transition, and the commit falls back to one frame.
	 */
	let announcedState = $state(untrack(() => win.state));

	/** Whether the box is allowed to animate. Read at gesture time, not at import. */
	function prefersReducedMotion(): boolean {
		return (
			typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
		);
	}

	$effect(() => {
		const next = win.state;
		// A layout-owned rectangle (tablet slot / phone app) never animates a
		// maximized transition: the box does not change, so an announcement that
		// waits for one would never arrive.
		if (!freeGeometry) {
			animatingGeometry = false;
			announcedState = next;
			return;
		}
		if (next === announcedState) {
			// Nothing to announce — but a transition CAN still be in flight from a
			// state change that was never announced: a rapid double click that
			// reverses a maximize before the 200 ms commit. Suppress the transition
			// in this same task, so the box an observer can already read (the state
			// says "open" again) is the final box, not a half-animated one. Without
			// this the class could also be left on, and a later drag would animate
			// `left/top` against a `data-window-bounds` that no longer matches.
			animatingGeometry = false;
			return;
		}
		// A minimized window is unmounted by the host; there is no transition to
		// wait for and the taskbar must show the new state immediately (A6).
		if (next === 'minimized') {
			animatingGeometry = false;
			announcedState = next;
			return;
		}
		const fromOrToMaximized =
			next === 'maximized' || untrack(() => announcedState) === 'maximized';
		if (!fromOrToMaximized || prefersReducedMotion()) {
			animatingGeometry = false;
			const frame = requestAnimationFrame(() => {
				announcedState = next;
			});
			return () => cancelAnimationFrame(frame);
		}
		animatingGeometry = true;
		const timer = setTimeout(() => {
			animatingGeometry = false;
			announcedState = next;
		}, 200);
		return () => clearTimeout(timer);
	});

	/** The chrome the announcement describes (same frame as `announcedState`). */
	const maximized = $derived(announcedState === 'maximized');

	/**
	 * The frame's surface. A phone app is full-bleed (no radius, no border, no
	 * floating shadow) so it reads as the application, not as a window that
	 * happens to be large; a tiled window keeps its border but not the active
	 * drop shadow, because a slot is already edge-to-edge.
	 */
	const frameClass = $derived(
		appMode
			? 'rounded-none border-0 bg-[var(--layer-window)]'
			: maximized
				? /* v3.3 (R137): a maximized window fills the workspace edge-to-edge — no
				     radius, no border; the surface stays --layer-window. */
					'rounded-none border-0 bg-[var(--layer-window)]'
				: freeGeometry
					? active
						? 'rounded-[10px] border border-[var(--window-border-active)] bg-[var(--layer-window)] shadow-[var(--elevation-window-active)]'
						: 'rounded-[10px] border border-[var(--window-border)] bg-[var(--layer-window)] shadow-[var(--elevation-window)]'
					: 'rounded-[10px] border border-[var(--window-border)] bg-[var(--layer-window)]'
	);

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
		// A gesture is never animated: the published bounds must equal the measured
		// rectangle at every read (see the class docblock).
		animatingGeometry = false;
		// Layout-owned geometry (tablet slot / phone app) has no drag: there is no
		// free rectangle to move, and pointer precision is exactly what a finger
		// does not have.
		if (!freeGeometry) return;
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
			// R55 review A1: the MOVE branch is clampMoveBounds (may hang over the
			// right/bottom edge, keeps left edge + 200px wide / 120px body visible).
			return clampMoveBounds(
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
		// A *move* that ends against a screen edge snaps instead of committing the
		// dragged rectangle: `snapWindow` owns the resulting geometry (and its
		// persistence), so the frame must not also write `onbounds`. Resizes never
		// snap — dragging a handle to the edge means "make it this big".
		if (current.handle === null && event) {
			const edge = edgeAt(event.clientX, event.clientY);
			if (edge && onsnap) {
				onsnap(edge);
				return;
			}
		}
		onbounds(nextBounds(current), true);
	}

	/** How close to a screen edge a move must end to snap there. */
	function edgeAt(clientX: number, clientY: number): SnapEdge | null {
		if (typeof window === 'undefined') return null;
		return snapEdgeAt(clientX, clientY, window.innerWidth);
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
		// Double-click-to-maximize is a mouse gesture; a touch double tap must not
		// re-layout a tiled slot or a phone app.
		if (!freeGeometry) return;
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
	 * The title bar's own menu — one entry today: pin this window to the desktop.
	 *
	 * It exists because a window is the only place where "this app WITH these
	 * parameters" is known: pinning the Files window that is showing
	 * `first/appdata` produces a shortcut to that directory, which is a different
	 * thing from the Files app tile. The pin is idempotent
	 * (`addShortcut` refuses a duplicate launch), so a double click cannot grow
	 * duplicates.
	 *
	 * It also has to be here rather than on the surface menu: the frame stops
	 * `contextmenu` propagation so a right-click inside a window never opens the
	 * DESKTOP menu (see the root element).
	 */
	const titlebarMenuItems = $derived([
		{
			id: 'pin-window',
			labelKey: 'desktop.menu.pinWindow',
			icon: Pin
		}
	]);

	function pickTitlebarMenu(id: string): void {
		if (id !== 'pin-window') return;
		desktopPreferences.pinShortcut(win.appId, win.initial);
	}

	/**
	 * A right-click inside the window belongs to the window, not to the desktop.
	 *
	 * `stopPropagation` (not `preventDefault` alone) is what keeps `DesktopShell`'s
	 * surface-menu trigger from opening; the hosted page's own context menus have
	 * ALREADY run by the time this handler sees the event, because they sit below
	 * this element in the tree and the event bubbles.
	 */
	function stopContextMenu(event: MouseEvent): void {
		event.stopPropagation();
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
	Stacking: the frame deliberately carries NO z-index (see the class docblock —
	this is the overlay-escape fix, not an omission). Windows are painted in DOM
	order, which the host keeps equal to the store's order, so the last sibling is
	the window on screen and an overlay rendered inside ANY window still paints
	above its siblings and above the dock. `data-window-z` publishes the pure stack
	position (`zIndexOf`) for the browser gate; `data-window-bounds` publishes the
	geometry (workspace coordinates) for the same reason.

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
	data-window-presentation={presented}
	data-window-active={active ? 'true' : 'false'}
	data-window-z={z}
	data-window-bounds="{rect.x},{rect.y},{rect.w},{rect.h}"
	data-window-animating={animatingGeometry ? 'true' : 'false'}
	style={boxStyle}
	oncontextmenu={stopContextMenu}
	class="desktop-window-enter pointer-events-auto absolute flex min-h-0 flex-col overflow-hidden {frameClass} {animatingGeometry
		? 'desktop-geometry'
		: ''}"
>
	<!-- The active-window accent. Shape, not tint: a 2px strip across the top
	     edge is visible even where the border colour is hard to compare. -->
	{#if active}
		<span
			data-window-active-accent
			aria-hidden="true"
			class="pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-primary"
		></span>
	{/if}

	<!--
		The title bar is the move handle. `touch-none` is what stops a drag from
		scrolling the page on a touch surface; `select-none` stops the title text
		from being selected under the pointer; `onmousedown` preventDefault covers
		the remaining browser defaults. All three are R1 guards kept on purpose:
		the browser gate caught the page scrolling on the first run.
	-->
	<ContextMenu
		label={i18n.t('desktop.windowMenuLabel', { name: title })}
		items={titlebarMenuItems}
		onPick={pickTitlebarMenu}
		id="window-menu-{win.windowId}"
	>
		<div
			data-window-titlebar
			role="presentation"
			class="flex {freeGeometry ? 'h-9' : 'h-12'} shrink-0 touch-none select-none items-center gap-0.5 border-b border-[var(--window-border)] px-1.5 {active
				? 'bg-[var(--layer-window-titlebar)]'
				: 'bg-[var(--layer-window-titlebar)]/60'}"
			onmousedown={handleTitlebarMouseDown}
			onpointerdown={handleTitlebarPointerDown}
			onpointermove={handleMove}
			onpointerup={endGesture}
			onpointercancel={endGesture}
			ondblclick={handleTitlebarDoubleClick}
			ondragstart={preventDragStart}
		>
			{#if appMode}
				<!--
					The phone's back affordance (R2.1-07): the phone keeps a STACK of
					apps, so "back" is "close this one and show the previous" — the
					platform gesture. It is a real button, not a history pop, because
					opening an app never navigates the browser: the window stack is the
					history, and it survives a reload through C6 persistence.
				-->
				<Button
					data-window-action="back"
					variant="ghost"
					size="icon-sm"
					class="desk-touch"
					aria-label={i18n.t('desktop.phone.back', { title })}
					onclick={() => (onback ?? onclose)()}
				>
					<ChevronLeft size={18} aria-hidden="true" />
				</Button>
			{/if}
			{#if !appMode}
				<!-- v3: macOS traffic lights — close (red), minimise (yellow), zoom (green) on the LEFT. -->
				<div data-window-traffic-lights class="flex shrink-0 items-center gap-0.5 pl-1">
					<Button
						data-window-action="close"
						variant="ghost"
						size="icon-sm"
						class="desk-touch group h-6 w-6 px-0"
						aria-label={i18n.t('desktop.windowClose', { title })}
						onclick={onclose}
					>
						<span class="grid h-3 w-3 place-items-center rounded-full ring-1 ring-black/10 {active ? 'bg-[#ff5f57]' : 'bg-muted-foreground/35'}">
							<X size={8} strokeWidth={3} aria-hidden="true" class="text-black/55 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
						</span>
					</Button>
					{#if !appMode}
						<Button
							data-window-action="minimize"
							variant="ghost"
							size="icon-sm"
							class="desk-touch group h-6 w-6 px-0"
							aria-label={i18n.t('desktop.windowMinimize', { title })}
							onclick={onminimize}
						>
							<span class="grid h-3 w-3 place-items-center rounded-full ring-1 ring-black/10 {active ? 'bg-[#febc2e]' : 'bg-muted-foreground/35'}">
								<Minus size={8} strokeWidth={3} aria-hidden="true" class="text-black/55 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
							</span>
						</Button>
					{/if}
					{#if freeGeometry}
						{#if maximized}
							<Button
								data-window-action="restore"
								variant="ghost"
								size="icon-sm"
								class="desk-touch group h-6 w-6 px-0"
								aria-label={i18n.t('desktop.windowRestoreSize', { title })}
								onclick={onrestore}
							>
								<span class="grid h-3 w-3 place-items-center rounded-full ring-1 ring-black/10 {active ? 'bg-[#28c840]' : 'bg-muted-foreground/35'}">
									<Minimize2 size={8} strokeWidth={3} aria-hidden="true" class="text-black/55 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
								</span>
							</Button>
						{:else}
							<Button
								data-window-action="maximize"
								variant="ghost"
								size="icon-sm"
								class="desk-touch group h-6 w-6 px-0"
								aria-label={i18n.t('desktop.windowMaximize', { title })}
								onclick={onmaximize}
							>
								<span class="grid h-3 w-3 place-items-center rounded-full ring-1 ring-black/10 {active ? 'bg-[#28c840]' : 'bg-muted-foreground/35'}">
									<Maximize2 size={8} strokeWidth={3} aria-hidden="true" class="text-black/55 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
								</span>
							</Button>
						{/if}
					{/if}
				</div>
			{/if}
			<Button
				variant="ghost"
				size="sm"
				onclick={onfocus}
				aria-label={i18n.t('desktop.windowFocus', { title })}
				class="min-w-0 flex-1 justify-start text-[0.8125rem]"
			>
				<!-- v3 (R71): the title bar carries the same coloured app tile as the Dock. -->
				<span
					class="grid h-[18px] w-[18px] shrink-0 place-items-center rounded-[5px] shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]"
					style={appTileStyle(win.pageId)}
					aria-hidden="true"
				>
					<DomainGlyph id={win.pageId} size={11} />
				</span>
				<span
					data-window-title
					class="truncate {active ? 'font-semibold text-foreground' : 'font-medium text-muted-foreground'}"
					>{title}</span
				>
			</Button>
			{#if appMode}
				<Button
					data-window-action="close"
					variant="ghost"
					size="icon-sm"
					class="desk-touch"
					aria-label={i18n.t('desktop.windowClose', { title })}
					onclick={onclose}
				>
					<X size={14} aria-hidden="true" />
				</Button>
			{/if}
		</div>
	</ContextMenu>

	<div data-window-body class="min-h-0 flex-1 overflow-auto bg-transparent {appMode ? 'p-3' : 'p-4'}">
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

	<!-- Eight resize handles. Hidden while maximized (the window already IS the
	     workspace, so every drag would be clamped away and the cursor would lie)
	     and when the layout owns the rectangle (a tiled slot / a phone app has no
	     free size to drag). -->
	{#if freeGeometry && !maximized}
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
