<script lang="ts">
	/**
	 * FilesPermissionsDialog (v3.4 R183-work) — the mode/owner/recursive
	 * permissions editor of FilesView. Presentational split only: stat/mode
	 * state, preview requests, guard/save decisions and /api/files RPC stay
	 * owned by FilesView; this component renders the dialog and calls back.
	 */
	import { Button } from '$lib/components/ui/button';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { Input } from '$lib/components/ui/input';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { PERM_WHOS, PERM_WHATS } from '$lib/file-permissions';
	import { Check, Loader2 } from '@lucide/svelte';

	let {
		instanceId,
		permTitle,
		permPath,
		permStat,
		permLoading,
		permLoadError,
		permMode,
		permOctal,
		permSymbolic,
		permCanEditMode,
		permCanEditOwner,
		permCanRecursive,
		permRecursive = $bindable(false),
		permUid = $bindable(''),
		permGid = $bindable(''),
		permDenials,
		permPreviewBusy,
		permPreviewCode,
		permCount,
		permSkipped,
		permError,
		permEditable,
		permSaveDisabled,
		permDirty,
		permSaving,
		bitAt,
		togglePermBit,
		refusalText,
		onSavePermissions,
		onResetPermissions
	}: {
		instanceId: string;
		permTitle: string;
		permPath: string;
		permStat: any;
		permLoading: boolean;
		permLoadError: string;
		permMode: any;
		permOctal: string;
		permSymbolic: string;
		permCanEditMode: boolean;
		permCanEditOwner: boolean;
		permCanRecursive: boolean;
		permRecursive?: boolean;
		permUid?: string;
		permGid?: string;
		permDenials: string[];
		permPreviewBusy: boolean;
		permPreviewCode: string | null;
		permCount: number | null;
		permSkipped: number;
		permError: string;
		permEditable: boolean;
		permSaveDisabled: boolean;
		permDirty: boolean;
		permSaving: boolean;
		bitAt: (who: any, what: any) => boolean;
		togglePermBit: (who: any, what: any) => void;
		refusalText: (code: string) => string;
		onSavePermissions: () => void;
		onResetPermissions: () => void;
	} = $props();
</script>

<div class="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] p-4">
	<Card class="w-full max-w-lg" role="dialog" aria-modal="true" aria-labelledby="perm-dialog-title-{instanceId}">
		<CardContent class="pt-6">
			<h3 id="perm-dialog-title-{instanceId}" class="mb-1 text-lg font-semibold">{permTitle}</h3>
			<p class="mb-4 truncate font-mono text-xs text-muted-foreground" title={permPath}>
				{permPath}
			</p>

			{#if permLoading}
				<p class="mb-4 flex items-center gap-2 text-sm text-muted-foreground" role="status">
					<Loader2 size={14} class="animate-spin" /> {i18n.t('files.perm.loading')}
				</p>
				<div class="flex justify-end">
					<Button variant="secondary" onclick={onResetPermissions}>{i18n.t('common.close')}</Button>
				</div>
			{:else if permLoadError}
				<p class="mb-4 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive-foreground" role="alert">{permLoadError}</p>
				<div class="flex justify-end">
					<Button variant="secondary" onclick={onResetPermissions}>{i18n.t('common.close')}</Button>
				</div>
			{:else if permStat && permMode}
				<!-- Operators read both spellings; the numeric is the one the
				     chmod endpoint's structured object round-trips, the symbolic
				     is the one `ls` prints. -->
				<div class="mb-3 flex flex-wrap items-baseline gap-x-4 gap-y-1">
					<span class="text-sm font-medium">{i18n.t('files.perm.mode')}</span>
					<span class="font-mono text-sm">{permOctal}</span>
					<span class="font-mono text-sm text-muted-foreground" title={i18n.t('files.perm.symbolic')}>{permSymbolic}</span>
				</div>

				<!-- The 3×3 rwx grid. Each cell is a toggle Button with
				     `aria-pressed`, not a native checkbox: the design-system
				     ratchet allows no new native input element, and to a
				     keyboard/screen reader this is the same two-state control. -->
				<div class="mb-3 grid grid-cols-4 items-center gap-1" role="group" aria-label={i18n.t('files.perm.mode')}>
					<span></span>
					{#each PERM_WHOS as who}
						<span class="text-center text-xs font-medium text-muted-foreground">{i18n.t(`files.perm.who.${who}`)}</span>
					{/each}
					{#each PERM_WHATS as what}
						<span class="text-xs text-muted-foreground">{i18n.t(`files.perm.what.${what}`)}</span>
						{#each PERM_WHOS as who}
							<Button
								size="xs"
								variant={bitAt(who, what) ? 'secondary' : 'ghost'}
								class="h-7 justify-center px-0"
								aria-pressed={bitAt(who, what)}
								aria-label={i18n.t('files.perm.bit', {
									who: i18n.t(`files.perm.who.${who}`),
									what: i18n.t(`files.perm.what.${what}`)
								})}
								disabled={!permCanEditMode}
								onclick={() => togglePermBit(who, what)}>
								{#if bitAt(who, what)}<Check size={12} />{:else}<span class="opacity-25">·</span>{/if}
							</Button>
						{/each}
					{/each}
				</div>

				<div class="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
					<span>{i18n.t('files.perm.special')}</span>
					<span class="rounded border border-border px-1.5 py-0.5 font-mono {permMode.setuid ? 'text-primary' : 'text-muted-foreground'}">{i18n.t('files.perm.special.setuid')} {permMode.setuid ? '1' : '0'}</span>
					<span class="rounded border border-border px-1.5 py-0.5 font-mono {permMode.setgid ? 'text-primary' : 'text-muted-foreground'}">{i18n.t('files.perm.special.setgid')} {permMode.setgid ? '1' : '0'}</span>
					<span class="rounded border border-border px-1.5 py-0.5 font-mono {permMode.sticky ? 'text-primary' : 'text-muted-foreground'}">{i18n.t('files.perm.special.sticky')} {permMode.sticky ? '1' : '0'}</span>
				</div>
				<p class="mb-4 text-xs text-muted-foreground">{i18n.t('files.perm.specialHint')}</p>

				<div class="mb-3 grid gap-3 sm:grid-cols-2">
					<div>
						<label for="perm-uid-{instanceId}" class="text-xs font-medium text-muted-foreground">{i18n.t('files.perm.ownerUid')}</label>
						{#if permCanEditOwner}
							<Input
								id="perm-uid-{instanceId}"
								type="text"
								inputmode="numeric"
								autocomplete="off"
								class="mt-1 font-mono"
								bind:value={permUid} />
						{:else}
							<p class="mt-1 font-mono text-sm">{permStat.uid}</p>
						{/if}
						<p class="mt-1 text-xs text-muted-foreground">
							{permStat.owner ?? i18n.t('files.perm.unknownUser', { uid: permStat.uid })}
						</p>
					</div>
					<div>
						<label for="perm-gid-{instanceId}" class="text-xs font-medium text-muted-foreground">{i18n.t('files.perm.groupGid')}</label>
						{#if permCanEditOwner}
							<Input
								id="perm-gid-{instanceId}"
								type="text"
								inputmode="numeric"
								autocomplete="off"
								class="mt-1 font-mono"
								bind:value={permGid} />
						{:else}
							<p class="mt-1 font-mono text-sm">{permStat.gid}</p>
						{/if}
						<p class="mt-1 text-xs text-muted-foreground">
							{permStat.group ?? i18n.t('files.perm.unknownGroup', { gid: permStat.gid })}
						</p>
					</div>
				</div>

				{#each permDenials as code}
					<p class="mb-1 text-xs text-muted-foreground">{refusalText(code)}</p>
				{/each}

				{#if permCanRecursive}
					<div class="mt-3 mb-3 rounded-md border border-border p-3">
						<Button
							variant={permRecursive ? 'secondary' : 'outline'}
							size="sm"
							class="gap-1"
							aria-pressed={permRecursive}
							onclick={() => (permRecursive = !permRecursive)}>
							{#if permRecursive}<Check size={12} />{/if}
							{i18n.t('files.perm.recursive')}
						</Button>
						<p class="mt-2 text-xs text-muted-foreground">{i18n.t('files.perm.recursiveHint')}</p>
						{#if permRecursive}
							{#if permPreviewBusy}
								<p class="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
									<Loader2 size={12} class="animate-spin" /> {i18n.t('files.perm.recursiveLoading')}
								</p>
							{:else if permPreviewCode}
								<p class="mt-2 text-xs text-destructive-foreground" role="alert">{refusalText(permPreviewCode)}</p>
							{:else if permCount !== null}
								<p class="mt-2 text-xs text-foreground" role="status">
									{permCount === 1
										? i18n.t('files.perm.recursiveCountOne')
										: i18n.t('files.perm.recursiveCountMany', { count: permCount })}
									{#if permSkipped > 0}
										{permSkipped === 1
											? i18n.t('files.perm.recursiveSkippedOne')
											: i18n.t('files.perm.recursiveSkippedMany', { count: permSkipped })}
									{/if}
								</p>
							{/if}
						{/if}
					</div>
				{/if}

				{#if permError}
					<p class="mb-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive-foreground" role="alert">{permError}</p>
				{/if}

				<div class="flex items-center justify-end gap-2">
					{#if permEditable}
						<Button
							onclick={onSavePermissions}
							disabled={permSaveDisabled}
							title={permDirty ? undefined : i18n.t('files.perm.noChange')}>
							{permSaving ? i18n.t('files.perm.saving') : i18n.t('common.save')}
						</Button>
					{/if}
					<Button variant="secondary" onclick={onResetPermissions} disabled={permSaving}>
						{permEditable ? i18n.t('common.cancel') : i18n.t('common.close')}
					</Button>
				</div>
			{/if}
		</CardContent>
	</Card>
</div>
