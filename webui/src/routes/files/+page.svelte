<script lang="ts">
	import { page } from '$app/state';
	import FilesView from '$lib/components/files/FilesView.svelte';
	import { initialFromQuery } from '$lib/files-view-state';

	/**
	 * `/files` — the route adapter around `FilesView` (DESKTOP.md R2 C4).
	 *
	 * The view is the single implementation. It is also what a desktop window
	 * hosts, which is why this file has ONE job and no logic beyond it: route
	 * mode is the only mode allowed to read the URL, and `?path=` / `?file=` are
	 * this route's public contract (bookmarked links, the Subvolumes page's
	 * "Restore files…" deep link, universal search's content hits). So the
	 * adapter parses the query and hands the result down as `initial`.
	 *
	 * What is deliberately NOT here: no listing, no fetch, no RPC, no selection,
	 * no toolbar, no `<h1>`. Every one of those lives in the view, so the route
	 * and a windowed copy cannot drift apart, and a test that reads this file
	 * cannot accidentally pass while the real behaviour moved.
	 *
	 * `initial` is derived from the URL, so a same-route navigation with a new
	 * query re-passes it; the view reads it once at mount (exactly what the old
	 * `onMount` + `window.location.search` did — a deep link seeds the instance,
	 * it does not keep steering it).
	 */
	const initial = $derived(initialFromQuery(page.url.search));
</script>

<FilesView {initial} />
