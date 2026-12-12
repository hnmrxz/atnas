<script lang="ts">
	/**
	 * `/vms` — a THIN ADAPTER (DESKTOP.md R2 C4).
	 *
	 * The one implementation is `VmsView`, which the desktop registry also hosts
	 * in a window (the frame installs an `AppHostContext`; the view prefers a
	 * window host over this route host). This file only says "route mode": `/vms`
	 * has no deep link, so there are no parameters to read.
	 *
	 * Nothing here imports `@xterm/xterm` or `@novnc/novnc`: the consoles load on
	 * demand inside the view, which is what keeps the registry importable by the
	 * Node test suite.
	 */
	import VmsView from '$lib/components/vms/VmsView.svelte';
	import { routeHost } from '$lib/components/desktop/context';
	import RouteHeading from '$lib/components/RouteHeading.svelte';

	const host = routeHost({ initial: {} });
</script>
	<RouteHeading key="nav.vms" />


<VmsView {host} />
