<script lang="ts">
	/**
	 * ATNAS UI v3.2 (R111) — original domain glyphs for the eight DSM domains.
	 *
	 * The first step of the ATNAS icon system: one hand-drawn 24×24 geometric
	 * glyph per domain (no third-party icon font, no Lucide path), drawn for the
	 * coloured squircle tiles. `currentColor` keeps them white on the gradient.
	 * Unknown ids fall back to a neutral ring so the component never renders
	 * empty.
	 */
	let { id, size = 18 }: { id: string; size?: number } = $props();
</script>

<svg
	viewBox="0 0 24 24"
	width={size}
	height={size}
	fill="none"
	stroke="currentColor"
	stroke-width="1.7"
	stroke-linecap="round"
	stroke-linejoin="round"
	aria-hidden="true"
	data-domain-glyph={id}
>
	{#if id === 'files-media'}
		<!-- two stacked photo cards with a sun -->
		<rect x="3" y="6" width="13" height="12" rx="2.5" />
		<path d="M8.5 14.5l3-3 2.5 2.5 1.5-1.5 2.5 2.5" />
		<circle cx="7.5" cy="10" r="1.1" />
		<path d="M19 8.2a2.6 2.6 0 012.4 2.6v7a2.6 2.6 0 01-2.6 2.6" />
	{:else if id === 'storage' || id === 'filesystems'}
		<!-- storage cylinder -->
		<ellipse cx="12" cy="6.2" rx="7" ry="2.8" />
		<path d="M5 6.2v11.6c0 1.55 3.13 2.8 7 2.8s7-1.25 7-2.8V6.2" />
		<path d="M5 12c0 1.55 3.13 2.8 7 2.8s7-1.25 7-2.8" />
	{:else if id === 'protection'}
		<!-- shield with a check -->
		<path d="M12 3l7 2.6v5.6c0 4.3-2.9 7.7-7 9.3-4.1-1.6-7-5-7-9.3V5.6z" />
		<path d="M8.7 11.8l2.4 2.4 4.2-4.4" />
	{:else if id === 'apps'}
		<!-- a box / container -->
		<path d="M4 8.2L12 4l8 4.2v7.6L12 20l-8-4.2z" />
		<path d="M4 8.2l8 4.2 8-4.2M12 12.4V20" />
	{:else if id === 'network'}
		<!-- three nodes joined by a trunk -->
		<circle cx="12" cy="6" r="2.4" />
		<circle cx="5.5" cy="17" r="2.4" />
		<circle cx="18.5" cy="17" r="2.4" />
		<path d="M12 8.4v3.2M12 11.6L6.8 15M12 11.6l5.2 3.4" />
	{:else if id === 'compute'}
		<!-- cpu chip -->
		<rect x="7" y="7" width="10" height="10" rx="2" />
		<path d="M10 7V4M14 7V4M10 20v-3M14 20v-3M7 10H4M7 14H4M20 10h-3M20 14h-3" />
		<rect x="10.4" y="10.4" width="3.2" height="3.2" rx="0.6" />
	{:else if id === 'monitor'}
		<!-- a small bar chart on a baseline -->
		<path d="M4 19h16" />
		<rect x="6" y="12" width="2.8" height="5" rx="0.8" />
		<rect x="10.6" y="8" width="2.8" height="9" rx="0.8" />
		<rect x="15.2" y="10" width="2.8" height="7" rx="0.8" />
	{:else if id === 'system'}
		<!-- gear: hub + four teeth -->
		<circle cx="12" cy="12" r="3.1" />
		<path d="M12 4.2v2.3M12 17.5v2.3M4.2 12h2.3M17.5 12h2.3M6.5 6.5l1.6 1.6M15.9 15.9l1.6 1.6M17.5 6.5l-1.6 1.6M8.1 15.9l-1.6 1.6" />
	{:else}
		<circle cx="12" cy="12" r="6.5" />
	{/if}
</svg>
