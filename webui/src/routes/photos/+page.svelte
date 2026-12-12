<script lang="ts">
	/**
	 * `/photos` — a THIN ADAPTER (DESKTOP.md R2 C4).
	 *
	 * No RPC, no scanning, no state. The one implementation is
	 * `PhotosView`, which the desktop registry also hosts in a window (the
	 * frame installs its own `AppHostContext`, and the view prefers a window
	 * host over this route host). This file exists only to say "route mode: the
	 * parameters, if any, come from the URL".
	 *
	 * Photos has never had a deep link, so there are no parameters to read: the
	 * adapter passes an empty `initial` and does not invent a `?path=` contract
	 * that bookmarks and universal search do not use. The view never touches
	 * `window.location.search`, because that global belongs to the browser tab and
	 * two windows would read the same value (C4).
	 */
	import PhotosView from '$lib/components/photos/PhotosView.svelte';
	import { routeHost } from '$lib/components/desktop/context';
	import RouteHeading from '$lib/components/RouteHeading.svelte';

	const host = routeHost({ initial: {} });
</script>
	<RouteHeading key="nav.photos" />


<PhotosView {host} />
