/**
 * The one channel between a window host and the view it renders (DESKTOP.md R2 C4).
 *
 * Written by the coordinator and frozen BEFORE the window manager, the files view and the
 * apps view were built in parallel, because three agents each inventing their own window
 * state is exactly the failure the R2 review predicted.
 *
 * Why a view needs this at all: `FilesView` and `AppsView` must run in TWO places - as the
 * `/files` and `/apps` routes, and inside a desktop window - from ONE implementation. The
 * difference between those two modes is only where the initial parameters come from and
 * whether the surface is active:
 *
 *   window mode  initial comes from openWindow(): explicit, per instance, serializable.
 *   route mode   initial comes from page.url.searchParams: the URL keeps its old meaning,
 *                so booked deep links (and the palette, and universal search) still work.
 *
 * The rule that makes multi-window correct: **in window mode a view must never read
 * window.location.search.** That global belongs to the browser tab, not to the window, so
 * two files windows would read the same query and fight each other. Route mode is the only
 * mode allowed to touch it, and it is the adapter's job, not the view's.
 */
import type { Component } from 'svelte';
import type { PageId } from '$lib/permissions';

/** Parameters a view receives. Every app declares its own keys; keep them serializable. */
export interface AppInitial {
	/** `/files`: directory to open, relative to `/fs` (e.g. `first/appdata`). */
	path?: string;
	/** `/files`: open the preview for this entry once the listing loads. */
	file?: string;
	/** `/apps`: installed app to reveal. */
	app?: string;
	/** `/apps`: template to open the create flow for. */
	template?: string;
}

/** What a hosted view is given. In route mode `windowId` is null and `active` is always true. */
export interface AppHostContext {
	/** Null means "no window" - the view is mounted by a route. */
	readonly windowId: string | null;
	/** Initial parameters, already normalised. Never read the URL in window mode. */
	readonly initial: AppInitial;
	/** Topmost, not minimized, and in the current session generation. */
	readonly active: boolean;
	readonly minimized: boolean;
	/** Open another app (or another instance of a multi-instance app). */
	openWindow(appId: string, initial?: AppInitial): string | null;
	/** Close this window. No-op in route mode. */
	closeWindow(): void;
	/** Update this window's title (e.g. the directory name). */
	setTitle(title: string): void;
	/** Re-fetch this window's data after a mutation, without reloading the desktop. */
	refresh(): void;
}

/**
 * The Svelte context key. `getContext(APP_HOST_CONTEXT)` returning undefined *is* the
 * route-mode signal - do not invent a second flag for it.
 */
export const APP_HOST_CONTEXT = Symbol('atnas:app-host');

/** Shape a view can use for a type-safe `getContext` call. */
export type AppHost = AppHostContext;

/** A view component: one implementation, mountable by a route adapter or by a window. */
export type AppViewComponent = Component<{ host: AppHostContext }>;

/**
 * Build the route-mode host. The adapter passes the parameters it read from the URL and
 * the actions that should happen when a route-mode view asks for them (usually `goto`).
 */
export function routeHost(options: {
	initial: AppInitial;
	openWindow?: (appId: string, initial?: AppInitial) => string | null;
	refresh?: () => void;
}): AppHostContext {
	return {
		windowId: null,
		initial: options.initial,
		active: true,
		minimized: false,
		openWindow: options.openWindow ?? (() => null),
		closeWindow: () => {
			/* route mode has no window to close */
		},
		setTitle: () => {
			/* the route's own <h1> is the title */
		},
		refresh: options.refresh ?? (() => {
			/* adapters that need it pass a reload */
		})
	};
}

/**
 * The whitelist of `initial` keys that may be persisted with a window (C6). Anything else
 * is dropped on save, so a future parameter that carries a path or a token cannot leak into
 * localStorage or come back for a different user.
 */
export const PERSISTABLE_INITIAL_KEYS: ReadonlyArray<keyof AppInitial> = [
	'path',
	'file',
	'app',
	'template'
];

/** Drop everything that is not on the whitelist. Used by the store on save AND on load. */
export function sanitizeInitial(initial: AppInitial | undefined): AppInitial {
	const out: AppInitial = {};
	if (!initial) return out;
	for (const key of PERSISTABLE_INITIAL_KEYS) {
		const value = initial[key];
		if (typeof value === 'string' && value.length > 0 && value.length <= 1024) {
			out[key] = value;
		}
	}
	return out;
}

/** Stable, URL-safe key for an app in the registry (the R2 contract's `appId`). */
export function appInitialKey(pageId: PageId, initial: AppInitial): string {
	const parts = PERSISTABLE_INITIAL_KEYS.filter((key) => initial[key]).map(
		(key) => `${key}=${encodeURIComponent(String(initial[key]))}`
	);
	return parts.length === 0 ? pageId : `${pageId}?${parts.join('&')}`;
}
