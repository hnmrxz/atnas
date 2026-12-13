<script lang="ts">
	/**
	 * Inline "Saving… / Saved / Not saved" confirmation for controls that store
	 * their value the moment they change.
	 *
	 * Why a component instead of a toast: a toast is global, transient and
	 * shared with every other action, so it cannot answer the question the
	 * operator actually has — "did THIS control save, or do I still need to
	 * press something?" The indicator sits next to the control, in the section
	 * that has no Save button, which is what makes the save model legible.
	 *
	 * The live region is mounted unconditionally so that text appearing later is
	 * announced (a live region inserted with its text already in it is often
	 * skipped by screen readers). `min-w-*` reservation is up to the caller.
	 */
	import { Check, LoaderCircle, TriangleAlert } from '@lucide/svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { saveStatusLabelKey, type SaveStatus } from './settingsSaveModel';

	let {
		status = 'idle',
		class: className = ''
	}: {
		status?: SaveStatus;
		class?: string;
	} = $props();

	const tone = $derived(
		status === 'error' ? 'text-destructive-foreground' : status === 'saved' ? 'text-foreground' : 'text-muted-foreground'
	);
</script>

<span
	role="status"
	aria-live="polite"
	data-save-indicator={status}
	class="inline-flex items-center gap-1 text-xs {tone} {className}"
>
	{#if status === 'saving'}
		<LoaderCircle class="h-3 w-3 animate-spin" aria-hidden="true" />
	{:else if status === 'saved'}
		<Check class="h-3 w-3" aria-hidden="true" />
	{:else if status === 'error'}
		<TriangleAlert class="h-3 w-3" aria-hidden="true" />
	{/if}
	{#if status !== 'idle'}{i18n.t(saveStatusLabelKey(status))}{/if}
</span>
