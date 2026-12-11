/**
 * Which `AppHostContext` an app view should use (DESKTOP.md R2 C4).
 *
 * ## The defect this exists to prevent
 *
 * A view has two ways in: the `/apps` (or `/files`) ROUTE ADAPTER passes an
 * explicit `host`/`initial` prop, and a desktop WINDOW FRAME installs the context
 * with `setContext(APP_HOST_CONTEXT, …)`. The desktop registry hosts the route
 * ADAPTER component inside the frame (`appRegistry.ts` imports
 * `routes/apps/+page.svelte`), so in window mode BOTH channels are present.
 *
 * Taking the prop first — the obvious reading of "an explicit prop wins" — is
 * wrong here, and silently so: the adapter's host is a route host
 * (`windowId: null`, `active: true` always, `initial` read from the browser
 * tab's URL). A window built from it reports itself as permanently active, so
 *
 *   - the C8 polling gate never fires (a covered window keeps polling: smoke
 *     A16 measured 9 RPC frames focused and 9 covered, i.e. UNCHANGED),
 *   - `openWindow` / `closeWindow` / `setTitle` become no-ops,
 *   - and two app windows would read the same `?app=` from the tab's URL.
 *
 * ## The rule
 *
 * Window mode is identified by `windowId !== null` — the C4 definition, not a
 * second flag and not the channel that carried the object. A host that has a
 * window id wins over one that does not; among equals, the prop wins (an
 * adapter/frame that prefers props keeps working), then the context, then the
 * caller's fallback. Pure, so the precedence table is unit-tested in Node.
 */
import type { AppHostContext } from '$lib/components/desktop/context';

export interface AppHostCandidates {
	/** The explicit `host` prop (a route adapter, or a frame that prefers props). */
	prop?: AppHostContext | null;
	/** The `setContext(APP_HOST_CONTEXT)` value a window frame installs. */
	context?: AppHostContext | null;
	/** Used when neither channel provided anything (a test or a bare mount). */
	fallback: AppHostContext;
}

/** Is this a window host (as opposed to a route host)? C4's single flag. */
export function isWindowHost(host: AppHostContext | null | undefined): boolean {
	return !!host && host.windowId !== null;
}

/** Pick the host a view should talk to. Never returns a falsy value. */
export function pickAppHost({ prop, context, fallback }: AppHostCandidates): AppHostContext {
	// Window mode beats route mode, whichever channel carried it.
	if (isWindowHost(prop)) return prop as AppHostContext;
	if (isWindowHost(context)) return context as AppHostContext;
	return prop ?? context ?? fallback;
}
