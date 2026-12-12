<script lang="ts">
	/**
	 * The page's heading level 1, for thin route adapters.
	 *
	 * `apps/+page.svelte` and its siblings are adapters (DESKTOP.md C4): they
	 * translate the URL into `initial` props and mount the one view implementation.
	 * `app-templates.page.test.ts` keeps them free of business logic — including
	 * `i18n.t(` — so the heading cannot be written inline there. It lives here
	 * instead: one element, one catalog key, no strings frozen at import time.
	 *
	 * `sr-only` because the visible title already exists in the page's own header;
	 * this is the heading landmark a screen-reader user jumps to, not a second
	 * visual title.
	 */
	import { i18n } from '$lib/i18n/i18n.svelte';

	let { key }: { key: string } = $props();
</script>

<h1 class="sr-only">{i18n.t(key)}</h1>
