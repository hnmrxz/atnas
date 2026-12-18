<script lang="ts">
	/**
	 * SnapshotsDialog (v3.4 R173-work) — the backup profile's snapshot list modal:
	 * loading line, empty line, or the snapshot table with Restore / Browse actions.
	 *
	 * Presentational only: BackupsView remains the single owner of
	 * viewSnapshotsId, snapshots/snapshotsLoading, activeJobs, openRestore(),
	 * openBrowse() and every RPC.
	 */
	import * as Dialog from '$lib/components/ui/dialog';
	import { Button } from '$lib/components/ui/button';
	import { i18n } from '$lib/i18n/i18n.svelte';

	let {
		open,
		loading,
		snapshots,
		busy,
		onclose,
		onrestore,
		onbrowse
	}: {
		open: boolean;
		loading: boolean;
		snapshots: any[];
		busy: boolean;
		onclose: () => void;
		onrestore: (snap: any) => void;
		onbrowse: (snapId: string) => void;
	} = $props();
</script>

<!-- Snapshots modal -->
<Dialog.Root {open} onOpenChange={(next) => { if (!next) onclose(); }}>
	<Dialog.Content class="flex max-h-[70vh] w-[90vw] max-w-3xl flex-col gap-0 bg-card p-0">
		<Dialog.Header class="border-b border-border px-4 py-3 pr-12">
			<Dialog.Title class="text-sm">{i18n.t('backups.snapshots')}</Dialog.Title>
		</Dialog.Header>
		<div class="flex-1 overflow-auto p-4">
			{#if loading}
				<p class="text-sm text-muted-foreground">{i18n.t('backups.loading')}</p>
			{:else if snapshots.length === 0}
				<p class="text-sm text-muted-foreground">{i18n.t('backups.noSnapshots')}</p>
			{:else}
				<table class="w-full text-sm">
					<thead>
						<tr class="border-b border-border text-xs text-muted-foreground">
							<th class="p-2 text-left">{i18n.t('backups.colId')}</th>
							<th class="p-2 text-left">{i18n.t('backups.colTime')}</th>
							<th class="p-2 text-left">{i18n.t('backups.colHost')}</th>
							<th class="p-2 text-left">{i18n.t('backups.colPaths')}</th>
							<th class="p-2 text-left"></th>
						</tr>
					</thead>
					<tbody>
						{#each snapshots as snap}
							<tr class="border-b border-border/50">
								<td class="p-2 font-mono text-xs">{snap.id.slice(0, 8)}</td>
								<td class="p-2 text-xs">{snap.time.slice(0, 19).replace('T', ' ')}</td>
								<td class="p-2 text-xs">{snap.hostname}</td>
								<td class="p-2 text-xs text-muted-foreground">{snap.paths.join(', ')}</td>
								<td class="p-2 text-right">
									<Button size="xs" variant="secondary" disabled={busy} onclick={() => onrestore(snap)}>
										{i18n.t('backups.restore')}
									</Button>
									<Button size="xs" variant="outline" onclick={() => onbrowse(snap.id)}>
										{i18n.t('backups.browse')}
									</Button>
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			{/if}
		</div>
	</Dialog.Content>
</Dialog.Root>
