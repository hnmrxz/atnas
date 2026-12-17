<script lang="ts">
	/**
	 * RunLogDialog (v3.4 R171-work) — the backup profile's run-log history modal:
	 * title, run description, Refresh action, loading line or the captured log.
	 *
	 * Presentational only: BackupsView remains the single owner of
	 * viewRunLogProfile, activeJobs, runLogLoading/runLogOutput, closeRunLogs()
	 * and loadRunLogs() (the RPC lives there).
	 */
	import * as Dialog from '$lib/components/ui/dialog';
	import { Button } from '$lib/components/ui/button';
	import { i18n } from '$lib/i18n/i18n.svelte';

	let {
		open,
		description,
		busy,
		output,
		onclose,
		onrefresh
	}: {
		open: boolean;
		description: string;
		busy: boolean;
		output: string;
		onclose: () => void;
		onrefresh: () => void;
	} = $props();
</script>

<!-- Backup profile history modal -->
<Dialog.Root {open} onOpenChange={(next) => { if (!next) onclose(); }}>
	<Dialog.Content class="flex max-h-[75vh] w-[92vw] max-w-4xl flex-col gap-0 bg-card p-0">
		<Dialog.Header class="border-b border-border px-4 py-3 pr-12">
			<Dialog.Title class="text-sm">{i18n.t('backups.historyTitle')}</Dialog.Title>
			<Dialog.Description class="text-xs">
				{description}
			</Dialog.Description>
		</Dialog.Header>
		<div class="min-h-0 flex-1 overflow-auto p-4">
			<div class="mb-3 flex justify-end">
				<Button size="xs" variant="secondary" disabled={busy} onclick={onrefresh}>
					{busy ? i18n.t('backups.loading') : i18n.t('backups.refresh')}
				</Button>
			</div>
			{#if busy && !output}
				<p class="text-sm text-muted-foreground">{i18n.t('backups.loadingLogs')}</p>
			{:else}
				<pre class="min-h-32 whitespace-pre-wrap break-words rounded-md bg-black/40 p-4 font-mono text-xs leading-relaxed text-foreground">{output}</pre>
			{/if}
		</div>
	</Dialog.Content>
</Dialog.Root>
