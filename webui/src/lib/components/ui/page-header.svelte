<script lang="ts">
	import { getContext, type Snippet } from 'svelte';
	import { APP_HOST_CONTEXT, type AppHostContext } from '$lib/components/desktop/context';

	// The ONE page header (docs/ui-design-system.md §4, D5).
	//
	// Three shapes coexisted: `.page-head` + `.page-title` + `.page-sub` (backups,
	// storage), a hand-rolled `text-2xl font-semibold` h1 (downloads), and a
	// toolbar-embedded title (photos). Same information, three type scales — the
	// "no unified product language" complaint in the review.
	//
	// This wraps the pre-existing `.page-*` CSS convention rather than inventing
	// new classes, so the pages that already used it look the same byte for byte.
	let {
		title,
		subtitle,
		actions,
		id
	}: {
		title: string;
		subtitle?: string;
		/** Page-level actions, right-aligned on wide screens, wrapped on phones. */
		actions?: Snippet;
		/** Optional id on the h1, for aria-labelledby references. */
		id?: string;
	} = $props();

	/**
	 * Inside a desktop window the frame's title bar already names the app, so a
	 * second 20px title directly below it is the "two title bars, two names"
	 * duplication the v2 review named. In window mode this header keeps only the
	 * actions; the window title is the title.
	 *
	 * Route mode is untouched (no host in context, or a null windowId), so the
	 * one-`<h1>`-per-page rule still holds where it is checked.
	 */
	const host = getContext<AppHostContext | undefined>(APP_HOST_CONTEXT);
	const inWindow = $derived(host?.windowId != null);
</script>

{#if !inWindow || actions}
	<div class="page-head" data-page-header>
		{#if !inWindow}
			<div class="min-w-0">
				<h1 class="page-title" {id} data-page-title>{title}</h1>
				{#if subtitle}
					<p class="page-sub" data-page-subtitle>{subtitle}</p>
				{/if}
			</div>
		{/if}
		{#if actions}
			<div class="page-actions">
				{@render actions()}
			</div>
		{/if}
	</div>
{/if}
