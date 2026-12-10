<script lang="ts">
	/**
	 * One progressbar, one place with the ARIA contract.
	 *
	 * `value == null` renders an indeterminate bar (no `aria-valuenow`, because a
	 * made-up number reads as real progress). A determinate bar always exposes
	 * `aria-valuenow` 0-100 and can add `aria-valuetext` for the human sentence.
	 * `label` is required: a progressbar without an accessible name is just a
	 * moving rectangle to a screen reader.
	 */
	let {
		value = null,
		label,
		valueText,
		trackClass = 'h-1.5 overflow-hidden rounded-full bg-muted',
		barClass = 'bg-primary',
		indeterminateClass = 'animate-pulse',
		indeterminateWidthClass = 'w-2/5'
	}: {
		value?: number | null;
		label: string;
		valueText?: string;
		trackClass?: string;
		barClass?: string;
		indeterminateClass?: string;
		indeterminateWidthClass?: string;
	} = $props();

	const clamped = $derived(
		value == null || !Number.isFinite(value) ? null : Math.max(0, Math.min(100, value))
	);
</script>

<div
	class={trackClass}
	role="progressbar"
	aria-label={label}
	aria-valuemin="0"
	aria-valuemax="100"
	aria-valuenow={clamped}
	aria-valuetext={valueText}
>
	{#if clamped === null}
		<div class="h-full {indeterminateWidthClass} {indeterminateClass} rounded-full {barClass}"></div>
	{:else}
		<div class="h-full rounded-full {barClass} transition-all" style={`width: ${clamped}%`}></div>
	{/if}
</div>
