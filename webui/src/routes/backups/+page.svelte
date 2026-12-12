<script lang="ts">
	/**
	 * `/backups` — a THIN ADAPTER (DESKTOP.md R2 C4).
	 *
	 * This file contains no business logic, no RPC and no backup UI. It mounts
	 * the ONE implementation of the backup centre
	 * (`$lib/components/backups/BackupsView.svelte`), which is also what a
	 * desktop window hosts.
	 *
	 * Route mode is the only mode allowed to read the URL: `?create=config` is
	 * this route's public deep link (the dashboard's "create a backup profile"
	 * call to action and attention links use it). It is read ONCE here and passed
	 * as `openCreate`; in window mode the view ignores it, because a window gets
	 * its parameters from `openWindow()`, never from the browser tab.
	 *
	 * Nothing else lives here — no listing, no polling, no dialogs — so the
	 * route and the windowed copy cannot drift apart.
	 */
	import { page } from '$app/state';
	import BackupsView from '$lib/components/backups/BackupsView.svelte';
	import RouteHeading from '$lib/components/RouteHeading.svelte';

	const openCreate = $derived(page.url.searchParams.get('create') === 'config');
</script>
	<RouteHeading key="nav.backups" />


<BackupsView {openCreate} />
