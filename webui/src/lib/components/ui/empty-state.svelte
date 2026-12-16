<script lang="ts">
	import type { Component } from 'svelte';
	import { Button } from '$lib/components/ui/button';

	// The ONE empty state (docs/ui-design-system.md §4/D4).
	//
	// Every app page used to hand-roll its own: a bare sentence here, an icon and
	// three lines there, sometimes an action, sometimes none. The rule this
	// component enforces is the one the review asked for: an empty state says
	// WHAT is empty, WHY it matters, and gives exactly ONE way out. The CSS
	// (`.empty` block in app.css) predates this component; it is reused, not
	// replaced, so the visual rhythm stays the same across pages.
	let {
		icon,
		title,
		body,
		hint,
		actionLabel,
		onaction,
		href,
		compact = false,
		/** v3.3 (R137): the refusal page needs its title to stay the page's <h1>. */
		headingTag = 'p'
	}: {
		/** Optional glyph, rendered in the tinted disc. */
		icon?: Component<{ size?: number | string; class?: string }>;
		title: string;
		body?: string;
		hint?: string;
		actionLabel?: string;
		onaction?: () => void;
		href?: string;
		/** Tighter padding for empty states inside a card or a small panel. */
		compact?: boolean;
		/** Tag for the title: 'p' (default) or 'h1' when the empty state IS the page. */
		headingTag?: 'p' | 'h1';
	} = $props();
</script>

<div class="empty" class:empty-compact={compact} data-empty-state>
	{#if icon}
		{@const Icon = icon}
		<span class="empty-icon" aria-hidden="true"><Icon size={18} /></span>
	{/if}
	{#if headingTag === 'h1'}
	<h1 class="empty-title" data-empty-title>{title}</h1>
{:else}
	<p class="empty-title" data-empty-title>{title}</p>
{/if}
	{#if body}
		<p class="empty-text" data-empty-body>{body}</p>
	{/if}
	{#if hint}
		<p class="meta" data-empty-hint>{hint}</p>
	{/if}
	{#if actionLabel && (onaction || href)}
		<div class="mt-1">
			{#if href}
				<Button size="sm" {href}>{actionLabel}</Button>
			{:else}
				<Button size="sm" onclick={onaction}>{actionLabel}</Button>
			{/if}
		</div>
	{/if}
</div>
