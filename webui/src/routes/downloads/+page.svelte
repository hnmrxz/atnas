<script lang="ts">
	/**
	 * `/downloads` — a THIN ADAPTER (DESKTOP.md R2 C4).
	 *
	 * The one implementation is `DownloadsView`, which the desktop registry also
	 * hosts in a window (the frame installs an `AppHostContext`, and the view
	 * prefers a window host over this route host, so a covered window stops
	 * polling). This file only says "route mode": there are no parameters to read,
	 * because `/downloads` never had a deep link.
	 *
	 * Nothing here reads `window.location.search` either — the view must be
	 * window-safe, and this adapter has nothing to translate.
	 */
	import DownloadsView from '$lib/components/downloads/DownloadsView.svelte';
	import { routeHost } from '$lib/components/desktop/context';
	import RouteHeading from '$lib/components/RouteHeading.svelte';

	const host = routeHost({ initial: {} });
</script>
	<RouteHeading key="nav.downloads" />


<DownloadsView {host} />
