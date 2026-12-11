<script lang="ts">
	/**
	 * `/filesystems` — the route ADAPTER around `StorageView` (DESKTOP.md
	 * R2.1-04, contract C4).
	 *
	 * The view is the single implementation; a desktop window hosts it directly.
	 * This file has ONE job and no logic beyond it: route mode is the only mode
	 * allowed to read the URL, and the URL is this route's public contract
	 * (`#diagnostics` from the old tab link, `?create` from the "create a
	 * filesystem" call to action). So the adapter reads it and hands the result
	 * down as mount-time props.
	 *
	 * What is deliberately NOT here: no RPC, no `getClient`, no listing, no
	 * toolbar, no dialogs, no `<h1>`. Everything the operator can do lives in the
	 * view, so the route and a windowed copy cannot drift apart, and
	 * `storage-adapter.test.ts` fails if an RPC creeps back in.
	 */
	import { page } from '$app/state';
	import StorageView from '$lib/components/storage/StorageView.svelte';
	import { storageTabFromUrl } from '$lib/storage-view-state';

	// Read ONCE, at mount: a deep link seeds the instance, it does not keep
	// steering it (the same rule `/files` and `/apps` follow).
	const tab = storageTabFromUrl(page.url.search, page.url.hash);
	const create = page.url.searchParams.has('create');
</script>

<StorageView initialTab={tab} createOnRequest={create} />
