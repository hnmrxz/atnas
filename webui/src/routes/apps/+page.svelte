<script lang="ts">
	/**
	 * `/apps` — a THIN ADAPTER (DESKTOP.md R2 C4).
	 *
	 * This file contains NO business logic and NO RPC. All it does is translate
	 * the browser's URL into the `initial` parameters an app view receives, and
	 * mount the one implementation of the application centre:
	 *
	 *   route mode   initial ← page.url.searchParams  (this file)
	 *   window mode  initial ← openWindow(appId, initial)  (the desktop's frame)
	 *
	 * The split matters because `window.location.search` belongs to the browser
	 * TAB, not to a window: two apps windows reading it would fight over `?app=`
	 * and `?template=`. So the query is read here, exactly once, at mount — deep
	 * links from universal search / the command palette keep their old meaning —
	 * and the view never touches the URL itself.
	 *
	 * Because the view is shared, every capability (installed catalogue, detail
	 * drawer, install wizard, template gallery, per-app storage provisioning) is
	 * identical whether the operator reached it as a route or as a window.
	 */
	import { page } from '$app/state';
	import AppsView from '$lib/components/apps/AppsView.svelte';
	import { routeHost } from '$lib/components/desktop/context';
	import RouteHeading from '$lib/components/RouteHeading.svelte';

	/**
	 * Read ONCE, at mount. `?app=` and `?template=` are deep links, not live
	 * filter state: re-reading them on every reactive tick would re-open the
	 * drawer/wizard the operator just closed. A same-route navigation that does
	 * not remount therefore keeps the initial parameters it arrived with, which
	 * is the same behaviour the previous page had (`applyDeepLink` ran in
	 * `onMount`).
	 */
	const host = routeHost({
		initial: {
			app: page.url.searchParams.get('app') ?? undefined,
			template: page.url.searchParams.get('template') ?? undefined
		}
	});

	// The view is mounted with an explicit host: route mode is "no window", and
	// `host.windowId === null` is how the view knows it may use plain navigation.
</script>
	<RouteHeading key="nav.apps" />


<AppsView {host} />
