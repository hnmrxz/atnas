<script lang="ts">
	/**
	 * RestoreDialog (v3.4 R170) — BackupsView's restore-into-filesystem dialog:
	 * target filesystem, optional subfolder (with computed destination preview)
	 * and the overwrite acknowledgement.
	 *
	 * Presentational only: BackupsView remains the single owner of the restore
	 * request (`startRestore`), the snapshot selection, the destination fields
	 * and every RPC. The fields are `$bindable` so the owner keeps the state.
	 */
	import * as Dialog from '$lib/components/ui/dialog';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { i18n } from '$lib/i18n/i18n.svelte';

	let {
		open,
		snapshot,
		filesystems,
		fs = $bindable(''),
		subpath = $bindable(''),
		allowOverwrite = $bindable(false),
		onclose,
		onstart
	}: {
		open: boolean;
		snapshot: any;
		filesystems: any[];
		fs?: string;
		subpath?: string;
		allowOverwrite?: boolean;
		onclose: () => void;
		onstart: () => void;
	} = $props();
</script>

<!-- Restore dialog -->
<Dialog.Root {open} onOpenChange={(next) => { if (!next) onclose(); }}>
	<Dialog.Content class="max-w-[32rem]">
		<Dialog.Header>
			<Dialog.Title>{i18n.t('backups.restoreTitle')}</Dialog.Title>
			<Dialog.Description class="text-xs">
				{#if snapshot}
					{i18n.t('backups.restoreBody', {
						id: snapshot.id.slice(0, 8),
						time: snapshot.time.slice(0, 19).replace('T', ' ')
					})}
				{/if}
			</Dialog.Description>
		</Dialog.Header>

		<div>
			<Label for="restore-fs">{i18n.t('backups.destinationFilesystem')}</Label>
			<select id="restore-fs" class="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" bind:value={fs}>
				{#each filesystems.filter((f) => f.mounted) as entry (entry.name)}
					<option value={entry.name}>{entry.name}</option>
				{/each}
			</select>
		</div>

		<div>
			<Label for="restore-subpath">{i18n.t('backups.subfolder')} <span class="text-xs font-normal text-muted-foreground">{i18n.t('backups.optional')}</span></Label>
			<Input id="restore-subpath" bind:value={subpath} placeholder={i18n.t('backups.placeholderRestoreSubpath')} class="mt-1 font-mono" />
			<p class="mt-1 text-xs text-muted-foreground font-mono">
				{i18n.t('backups.destinationPath', { path: `/fs/${fs || '<fs>'}${subpath ? '/' + subpath.replace(/^\/+/, '') : ''}` })}
			</p>
		</div>

		<label class="flex items-center gap-2 text-sm">
			<input type="checkbox" bind:checked={allowOverwrite} class="rounded border-input" />
			{i18n.t('backups.overwrite')}
		</label>

		<Dialog.Footer>
			<Button variant="secondary" size="sm" onclick={onclose}>{i18n.t('common.cancel')}</Button>
			<Button size="sm" disabled={!fs} onclick={onstart}>{i18n.t('backups.restore')}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
