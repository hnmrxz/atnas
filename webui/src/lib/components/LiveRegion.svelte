<script lang="ts">
	/**
	 * Polite announcement slot for state transitions the operator cannot see.
	 *
	 * The element is always in the DOM and only its text changes. Inserting a
	 * live region that already contains text is announced inconsistently across
	 * screen readers, and re-announcing on every status poll is worse than
	 * silence - callers must only pass a new `message` when their pure diff says
	 * something actually changed (see `$lib/operation-announcements`).
	 */
	let { message }: { message: string } = $props();
</script>

<p class="sr-only" role="status" aria-live="polite" aria-atomic="true">{message}</p>
