<script lang="ts">
	/**
	 * FilesEntryDialogs (v3.4 R182-work) — the new-folder, rename, delete
	 * confirmation and guest-share creation dialogs of FilesView.
	 * Presentational split only: validation, unsaved guards, clipboard/API
	 * calls and all resulting state remain owned by FilesView.
	 */
	import { Button } from '$lib/components/ui/button';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { Input } from '$lib/components/ui/input';
	import FileDialog from './FileDialog.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { requiredFieldCls } from '$lib/utils';
	import { Check, Copy } from '@lucide/svelte';
	import type { FileEntry } from '$lib/files-view';
	import { qrMatrix, qrSvgPath } from '$lib/qr';

	let {
		instanceId,
		viewPath,
		newFolderOpen = $bindable(false),
		newDirName = $bindable(''),
		mkdirTried,
		renameOpen = $bindable(false),
		renameTarget,
		renameValue = $bindable(''),
		renameTried,
		deleteTarget,
		shareTarget,
		shareUrl,
		shareCopied,
		shareExpiry = $bindable('7'),
		sharePassword = $bindable(''),
		shareMaxDownloads = $bindable<number | undefined>(undefined),
		shareNote = $bindable(''),
		shareBusy,
		shareError,
		onBeforeCloseNewFolder,
		onCloseNewFolder,
		onRequestCloseNewFolder,
		onCreateDir,
		onBeforeCloseRename,
		onCloseRename,
		onRequestCloseRename,
		onConfirmRename,
		onConfirmDelete,
		onCancelDelete,
		onCopyShareUrl,
		onCloseShare,
		onCreateShare
	}: {
		instanceId: string;
		viewPath: string;
		newFolderOpen?: boolean;
		newDirName?: string;
		mkdirTried: boolean;
		renameOpen?: boolean;
		renameTarget: FileEntry | null;
		renameValue?: string;
		renameTried: boolean;
		deleteTarget: FileEntry | null;
		shareTarget: FileEntry | null;
		shareUrl: string | null;
		shareCopied: boolean;
		shareExpiry?: string;
		sharePassword?: string;
		shareMaxDownloads?: number | undefined;
		shareNote?: string;
		shareBusy: boolean;
		shareError: string;
		onBeforeCloseNewFolder: () => boolean;
		onCloseNewFolder: () => void;
		onRequestCloseNewFolder: () => void;
		onCreateDir: () => void;
		onBeforeCloseRename: () => boolean;
		onCloseRename: () => void;
		onRequestCloseRename: () => void;
		onConfirmRename: () => void;
		onConfirmDelete: () => void;
		onCancelDelete: () => void;
		onCopyShareUrl: () => void;
		onCloseShare: () => void;
		onCreateShare: () => void;
	} = $props();

	const shareQr = $derived.by(() => {
		if (!shareUrl) return null;
		try {
			return qrMatrix(shareUrl);
		} catch {
			return null;
		}
	});
</script>

<!-- New folder modal (A8). Everything it renders is per instance
     (`newFolderOpen`, `newDirName`, the guard id), so two Files windows own two
     independent dialogs. -->
<FileDialog
	bind:open={newFolderOpen}
	title={i18n.t('files.newFolder')}
	description={i18n.t('files.newFolderIn', { path: `/fs/${viewPath}` })}
	onBeforeClose={onBeforeCloseNewFolder}
	onOpenChange={(next) => {
		if (!next) onCloseNewFolder();
	}}>
	<label class="block">
		<span class="sr-only">{i18n.t('files.folderName')}</span>
		<!-- svelte-ignore a11y_autofocus -->
		<Input
			id="files-new-folder-name-{instanceId}"
			data-files-new-folder-input
			type="text"
			bind:value={newDirName}
			placeholder={i18n.t('files.folderName')}
			class={requiredFieldCls(!newDirName.trim(), mkdirTried)}
			onkeydown={(e) => {
				if (e.key === 'Enter') onCreateDir();
			}}
			autofocus
		/>
	</label>
	{#if mkdirTried && !newDirName.trim()}
		<p class="text-xs text-destructive-foreground" role="alert">
			{i18n.t('files.batchRename.problem.empty')}
		</p>
	{/if}
	{#snippet footer()}
		<Button variant="secondary" onclick={onRequestCloseNewFolder}>{i18n.t('common.cancel')}</Button>
		<Button onclick={onCreateDir}>{i18n.t('common.create')}</Button>
	{/snippet}
</FileDialog>

<!-- Rename modal: the panel is FileDialog, so close paths, focus restore and
     Escape belong to the primitive; an edited name goes through the guard. -->
<FileDialog
	bind:open={renameOpen}
	title={renameTarget?.is_dir ? i18n.t('files.renameTitleFolder') : i18n.t('files.renameTitleFile')}
	description={renameTarget ? i18n.t('files.renameNewName', { name: renameTarget.name }) : ''}
	onBeforeClose={onBeforeCloseRename}
	onOpenChange={(next) => {
		if (!next) onCloseRename();
	}}>
	<label class="block">
		<span class="sr-only">{i18n.t('files.renameNewName', { name: renameTarget?.name ?? '' })}</span>
		<!-- svelte-ignore a11y_autofocus -->
		<Input
			id="files-rename-name-{instanceId}"
			type="text"
			bind:value={renameValue}
			class="font-mono {requiredFieldCls(!renameValue.trim() || renameValue === renameTarget?.name, renameTried)}"
			onkeydown={(e) => {
				if (e.key === 'Enter') onConfirmRename();
			}}
			autofocus
		/>
	</label>
	{#if renameTried && !renameValue.trim()}
		<p class="text-xs text-destructive-foreground" role="alert">
			{i18n.t('files.batchRename.problem.empty')}
		</p>
	{:else if renameTried && renameValue === renameTarget?.name}
		<p class="text-xs text-destructive-foreground" role="alert">{i18n.t('files.renameUnchanged')}</p>
	{/if}
	{#snippet footer()}
		<Button variant="secondary" onclick={onRequestCloseRename}>{i18n.t('common.cancel')}</Button>
		<Button onclick={onConfirmRename}>{i18n.t('files.rename')}</Button>
	{/snippet}
</FileDialog>

<!-- Delete confirmation -->
{#if deleteTarget}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)]">
		<Card class="w-full max-w-sm">
			<CardContent class="pt-6">
				<h3 class="mb-2 text-lg font-semibold">{deleteTarget.is_dir ? i18n.t('files.deleteTitleFolder') : i18n.t('files.deleteTitleFile')}</h3>
				<p class="mb-4 text-sm text-muted-foreground">
					{#if deleteTarget.is_dir}
						{i18n.t('files.deleteFolderBody', { name: deleteTarget.name })}
					{:else}
						{i18n.t('files.deleteFileBody', { name: deleteTarget.name })}
					{/if}
				</p>
				<div class="flex gap-2">
					<Button variant="destructive" onclick={onConfirmDelete}>{i18n.t('common.delete')}</Button>
					<Button variant="secondary" onclick={onCancelDelete}>{i18n.t('common.cancel')}</Button>
				</div>
			</CardContent>
		</Card>
	</div>
{/if}

<!-- Guest share creation -->
{#if shareTarget}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)]">
		<Card class="w-full max-w-md">
			<CardContent class="pt-6">
				{#if shareUrl}
					<h3 class="mb-2 text-lg font-semibold">{i18n.t('files.share.linkReady')}</h3>
					<p class="mb-3 text-sm text-muted-foreground">
						{i18n.t('files.share.copyNow')}<a href="/sharing#guest" class="underline">{i18n.t('files.share.guestShares')}</a>{i18n.t('files.share.copyNowTail')}
					</p>
					<div class="mb-4 flex items-center gap-2">
						<input
							class="h-9 w-full rounded-md border border-input bg-transparent px-3 font-mono text-xs"
							readonly
							value={shareUrl} />
						<Button variant="secondary" size="sm" onclick={onCopyShareUrl}>
							{#if shareCopied}<Check size={14} class="mr-1" /> {i18n.t('files.share.copied')}{:else}<Copy size={14} class="mr-1" /> {i18n.t('files.copy')}{/if}
						</Button>
					</div>
					{#if shareQr}
						<div class="mb-4 flex flex-col items-center gap-1">
							<svg
								class="h-40 w-40 rounded-md border border-border bg-white p-1"
								viewBox="0 0 {shareQr.length + 8} {shareQr.length + 8}"
								role="img"
								aria-label={i18n.t('files.share.qrAlt')}
								data-guest-share-qr
								shape-rendering="crispEdges">
								<rect width={shareQr.length + 8} height={shareQr.length + 8} fill="#ffffff" />
								<path d={qrSvgPath(shareQr)} fill="#000000" />
							</svg>
							<span class="text-xs text-muted-foreground">{i18n.t('files.share.qrHint')}</span>
						</div>
					{:else}
						<p class="mb-4 text-xs text-muted-foreground">{i18n.t('files.share.qrUnavailable')}</p>
					{/if}
					<div class="flex justify-end">
						<Button onclick={onCloseShare}>{i18n.t('files.share.done')}</Button>
					</div>
				{:else}
					<h3 class="mb-1 text-lg font-semibold">{shareTarget.is_dir ? i18n.t('files.shareTitleFolder') : i18n.t('files.shareTitleFile')}</h3>
					<p class="mb-4 text-sm text-muted-foreground">
						{i18n.t('files.share.body', { name: shareTarget.name })}
					</p>

					<div class="mb-4">
						<label for="share-expiry-{instanceId}" class="text-sm font-medium">{i18n.t('files.share.expires')}</label>
						<select
							id="share-expiry-{instanceId}"
							bind:value={shareExpiry}
							class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
							<option value="1">{i18n.t('files.share.expiry1')}</option>
							<option value="7">{i18n.t('files.share.expiry7')}</option>
							<option value="30">{i18n.t('files.share.expiry30')}</option>
							<option value="0">{i18n.t('files.share.never')}</option>
						</select>
					</div>

					<div class="mb-4">
						<label for="share-password-{instanceId}" class="text-sm font-medium">{i18n.t('files.share.password')} <span class="text-muted-foreground">{i18n.t('files.share.optional')}</span></label>
						<input
							id="share-password-{instanceId}"
							type="password"
							autocomplete="new-password"
							bind:value={sharePassword}
							placeholder={i18n.t('files.share.noPassword')}
							class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm" />
					</div>

					<div class="mb-4">
						<label for="share-maxdl-{instanceId}" class="text-sm font-medium">{i18n.t('files.share.downloadLimit')} <span class="text-muted-foreground">{i18n.t('files.share.optional')}</span></label>
						<input
							id="share-maxdl-{instanceId}"
							type="number"
							min="1"
							bind:value={shareMaxDownloads}
							placeholder={i18n.t('files.share.unlimited')}
							class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm" />
					</div>

					<div class="mb-4">
						<label for="share-note-{instanceId}" class="text-sm font-medium">{i18n.t('files.share.note')} <span class="text-muted-foreground">{i18n.t('files.share.optional')}</span></label>
						<input
							id="share-note-{instanceId}"
							bind:value={shareNote}
							placeholder={i18n.t('files.share.notePlaceholder')}
							class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm" />
					</div>
					{#if shareError}
						<p class="mb-4 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive-foreground" role="alert">{shareError}</p>
					{/if}

					<div class="flex justify-end gap-2">
						<Button variant="secondary" onclick={onCloseShare} disabled={shareBusy}>{i18n.t('common.cancel')}</Button>
						<Button onclick={onCreateShare} disabled={shareBusy}>{shareBusy ? i18n.t('files.share.creating') : i18n.t('files.share.createLink')}</Button>
					</div>
				{/if}
			</CardContent>
		</Card>
	</div>
{/if}
