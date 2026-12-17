<script lang="ts">
	/**
	 * EditBackupProfileForm (v3.4 R178-work) — the inline editor shown under
	 * an existing backup profile card. Presentational split only: each field
	 * is bindable back to BackupsView, which keeps ownership of startEdit,
	 * target-change detection, validation, saveEdit and every RPC.
	 */
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { formatDateTime } from '$lib/format';
	import { FolderOpen } from '@lucide/svelte';
	import type { BackupProfile } from '$lib/types';

	type BackupTargetType = 'local' | 's3' | 'sftp' | 'rest' | 'b2';
	type SchedulePreset = 'hourly' | 'daily' | 'weekly' | 'custom';

	let {
		profile,
		busy,
		editName = $bindable(''),
		editSources = $bindable(''),
		editTargetType = $bindable<BackupTargetType>('local'),
		editLocalPath = $bindable(''),
		editS3Endpoint = $bindable(''),
		editS3Region = $bindable(''),
		editS3Bucket = $bindable(''),
		editS3Key = $bindable(''),
		editS3Secret = $bindable(''),
		editSftpHost = $bindable(''),
		editSftpUser = $bindable(''),
		editSftpPath = $bindable(''),
		editSftpPort = $bindable(''),
		editRestUrl = $bindable(''),
		editRestUser = $bindable(''),
		editRestPassword = $bindable(''),
		editB2Bucket = $bindable(''),
		editB2BucketId = $bindable(''),
		editB2Id = $bindable(''),
		editB2Key = $bindable(''),
		editTrustedCacert = $bindable(''),
		editSchedulePreset,
		editSchedule = $bindable(''),
		editPassword = $bindable(''),
		editKeepLast = $bindable(''),
		editKeepDaily = $bindable(''),
		editKeepWeekly = $bindable(''),
		editKeepMonthly = $bindable(''),
		editKeepYearly = $bindable(''),
		editImmutableDays = $bindable(''),
		onBrowse,
		onApplyEditSchedulePreset,
		onsave,
		oncancel
	}: {
		profile: BackupProfile;
		busy: boolean;
		editName?: string;
		editSources?: string;
		editTargetType?: BackupTargetType;
		editLocalPath?: string;
		editS3Endpoint?: string;
		editS3Region?: string;
		editS3Bucket?: string;
		editS3Key?: string;
		editS3Secret?: string;
		editSftpHost?: string;
		editSftpUser?: string;
		editSftpPath?: string;
		editSftpPort?: string;
		editRestUrl?: string;
		editRestUser?: string;
		editRestPassword?: string;
		editB2Bucket?: string;
		editB2BucketId?: string;
		editB2Id?: string;
		editB2Key?: string;
		editTrustedCacert?: string;
		editSchedulePreset: SchedulePreset;
		editSchedule?: string;
		editPassword?: string;
		editKeepLast?: string;
		editKeepDaily?: string;
		editKeepWeekly?: string;
		editKeepMonthly?: string;
		editKeepYearly?: string;
		editImmutableDays?: string;
		onBrowse: () => void;
		onApplyEditSchedulePreset: (preset: SchedulePreset) => void;
		onsave: () => void;
		oncancel: () => void;
	} = $props();
</script>

<div class="mt-4 border-t border-border pt-4 space-y-3">
	<div class="grid grid-cols-2 gap-3">
		<div>
			<Label>{i18n.t('backups.name')}</Label>
			<Input bind:value={editName} class="mt-1" />
		</div>
		<div>
			<Label>{i18n.t('backups.sourcesCommaSep')}</Label>
			<div class="mt-1 flex gap-2">
				<Input bind:value={editSources} class="font-mono" />
				<Button variant="outline" size="sm" onclick={onBrowse} title={i18n.t('backups.browseTitle')}>
					<FolderOpen size={14} />
				</Button>
			</div>
		</div>
	</div>

	<div>
		<Label>{i18n.t('backups.target')}</Label>
		<div class="mt-1 flex w-fit rounded-md border border-border text-xs">
			{#each ['local', 's3', 'sftp', 'rest', 'b2'] as t}
				<button onclick={() => editTargetType = t as BackupTargetType}
					class="px-3 py-1.5 font-medium transition-colors first:rounded-l-md last:rounded-r-md {editTargetType === t ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}"
				>{t.toUpperCase()}</button>
			{/each}
		</div>
		{#if profile.repo_initialized}
			<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.repoInitializedNotice')}</p>
		{/if}
	</div>

	{#if editTargetType === 'local'}
		<div>
			<Label for="ed-local-path">{i18n.t('backups.path')}</Label>
			<Input id="ed-local-path" bind:value={editLocalPath} placeholder="/fs/first/backups" class="mt-1 font-mono" />
		</div>
	{:else if editTargetType === 's3'}
		<div class="grid grid-cols-2 gap-3">
			<div><Label for="ed-s3-ep">{i18n.t('backups.endpoint')}</Label><Input id="ed-s3-ep" bind:value={editS3Endpoint} placeholder={i18n.t('backups.placeholderS3Endpoint')} class="mt-1 font-mono" /></div>
			<div><Label for="ed-s3-rg">{i18n.t('backups.region')}</Label><Input id="ed-s3-rg" bind:value={editS3Region} placeholder={i18n.t('backups.placeholderS3Region')} class="mt-1 font-mono" /></div>
			<div><Label for="ed-s3-bk">{i18n.t('backups.bucket')}</Label><Input id="ed-s3-bk" bind:value={editS3Bucket} placeholder={i18n.t('backups.placeholderS3Bucket')} class="mt-1 font-mono" /></div>
			<div><Label for="ed-s3-key">{i18n.t('backups.accessKey')}</Label><Input id="ed-s3-key" bind:value={editS3Key} class="mt-1 font-mono" /></div>
			<div class="col-span-2">
				<Label for="ed-s3-sec">{i18n.t('backups.secretKey')}</Label>
				<Input id="ed-s3-sec" type="password" bind:value={editS3Secret} placeholder={i18n.t('backups.keepExisting')} class="mt-1 font-mono" />
			</div>
		</div>
	{:else if editTargetType === 'sftp'}
		<div class="grid grid-cols-4 gap-3">
			<div><Label for="ed-sftp-h">{i18n.t('backups.host')}</Label><Input id="ed-sftp-h" bind:value={editSftpHost} placeholder={i18n.t('backups.placeholderSftpHost')} class="mt-1 font-mono" /></div>
			<div><Label for="ed-sftp-port">{i18n.t('backups.port')}</Label><Input id="ed-sftp-port" type="number" bind:value={editSftpPort} placeholder="22" class="mt-1 font-mono" /></div>
			<div><Label for="ed-sftp-u">{i18n.t('backups.user')}</Label><Input id="ed-sftp-u" bind:value={editSftpUser} placeholder={i18n.t('backups.placeholderSftpUser')} class="mt-1 font-mono" /></div>
			<div><Label for="ed-sftp-p">{i18n.t('backups.path')}</Label><Input id="ed-sftp-p" bind:value={editSftpPath} placeholder="/backups/atnas" class="mt-1 font-mono" /></div>
		</div>
	{:else if editTargetType === 'rest'}
		<div>
			<Label for="ed-rest">{i18n.t('backups.restUrl')}</Label>
			<Input id="ed-rest" bind:value={editRestUrl} placeholder="https://rest-server:8000/atnas" class="mt-1 font-mono" />
		</div>
		<div class="grid grid-cols-2 gap-3">
			<div><Label for="ed-rest-user">{i18n.t('backups.username')}</Label><Input id="ed-rest-user" bind:value={editRestUser} placeholder={i18n.t('backups.placeholderRestUser')} class="mt-1 font-mono" /></div>
			<div>
				<Label for="ed-rest-pass">{i18n.t('backups.password')}</Label>
				<Input id="ed-rest-pass" type="password" bind:value={editRestPassword} placeholder={i18n.t('backups.keepExisting')} class="mt-1 font-mono" />
			</div>
		</div>
	{:else if editTargetType === 'b2'}
		<div class="grid grid-cols-2 gap-3">
			<div><Label for="ed-b2-bk">{i18n.t('backups.bucketName')}</Label><Input id="ed-b2-bk" bind:value={editB2Bucket} class="mt-1 font-mono" /></div>
			<div><Label for="ed-b2-bkid">{i18n.t('backups.bucketId')}</Label><Input id="ed-b2-bkid" bind:value={editB2BucketId} class="mt-1 font-mono" /></div>
			<div><Label for="ed-b2-id">{i18n.t('backups.applicationKeyId')}</Label><Input id="ed-b2-id" bind:value={editB2Id} class="mt-1 font-mono" /></div>
			<div>
				<Label for="ed-b2-key">{i18n.t('backups.applicationKey')}</Label>
				<Input id="ed-b2-key" type="password" bind:value={editB2Key} placeholder={i18n.t('backups.keepExisting')} class="mt-1 font-mono" />
			</div>
		</div>
		<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.b2EditHelp')}</p>
	{/if}

	{#if editTargetType === 'rest' || editTargetType === 's3' || editTargetType === 'b2'}
		<div>
			<Label for="ed-cacert">{i18n.t('backups.trustedCa')} <span class="text-xs font-normal text-muted-foreground">{i18n.t('backups.optional')}</span></Label>
			<textarea id="ed-cacert" bind:value={editTrustedCacert}
				placeholder={'-----BEGIN CERTIFICATE-----\nMIID…\n-----END CERTIFICATE-----'}
				rows="5"
				class="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs"></textarea>
			<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.trustedCaEditHelp')}</p>
		</div>
	{/if}

	<div>
		<Label>{i18n.t('backups.schedule')}</Label>
		<div class="mt-1 flex w-fit rounded-md border border-border text-xs">
			{#each [['hourly', 'backups.schedHourly'], ['daily', 'backups.schedDaily'], ['weekly', 'backups.schedWeekly'], ['custom', 'backups.schedCustom']] as [val, labelKey]}
				<button onclick={() => onApplyEditSchedulePreset(val as SchedulePreset)}
					class="px-3 py-1.5 font-medium transition-colors first:rounded-l-md last:rounded-r-md {editSchedulePreset === val ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}"
				>{i18n.t(labelKey)}</button>
			{/each}
		</div>
		{#if editSchedulePreset === 'custom'}
			<Input bind:value={editSchedule} placeholder={i18n.t('backups.schedulePlaceholder')} class="mt-2 max-w-md font-mono" />
			<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.scheduleHelp')}</p>
		{:else if editSchedule}
			<p class="mt-2 text-xs text-muted-foreground font-mono">{editSchedule}</p>
		{/if}
	</div>
	<div>
		<Label>{i18n.t('backups.encryptionPassword')}</Label>
		<Input type="password" bind:value={editPassword} placeholder={i18n.t('backups.keepExisting')} class="mt-1 max-w-md" />
	</div>
	<div>
		<Label>{i18n.t('backups.retention')}</Label>
		<div class="mt-1 grid grid-cols-5 gap-3">
			<div><label for="ed-kl" class="text-xs text-muted-foreground">{i18n.t('backups.keepLast')}</label><Input id="ed-kl" type="number" bind:value={editKeepLast} class="mt-1" /></div>
			<div><label for="ed-kd" class="text-xs text-muted-foreground">{i18n.t('backups.keepDaily')}</label><Input id="ed-kd" type="number" bind:value={editKeepDaily} class="mt-1" /></div>
			<div><label for="ed-kw" class="text-xs text-muted-foreground">{i18n.t('backups.keepWeekly')}</label><Input id="ed-kw" type="number" bind:value={editKeepWeekly} class="mt-1" /></div>
			<div><label for="ed-km" class="text-xs text-muted-foreground">{i18n.t('backups.keepMonthly')}</label><Input id="ed-km" type="number" bind:value={editKeepMonthly} class="mt-1" /></div>
			<div><label for="ed-ky" class="text-xs text-muted-foreground">{i18n.t('backups.keepYearly')}</label><Input id="ed-ky" type="number" bind:value={editKeepYearly} class="mt-1" /></div>
		</div>
	</div>
	<div>
		<Label for="ed-immutable">{i18n.t('backups.protection')}</Label>
		<div class="mt-1 flex flex-wrap items-end gap-3">
			<div>
				<label for="ed-immutable" class="text-xs text-muted-foreground">{i18n.t('backups.protectionDays')}</label>
				<Input id="ed-immutable" type="number" min="1" max="3650" bind:value={editImmutableDays} placeholder={i18n.t('backups.protectionKeep')} class="mt-1 w-32" />
			</div>
			<p class="text-xs text-muted-foreground">
				{#if typeof profile.immutable_until === 'number' && profile.immutable_until * 1000 > Date.now()}
					{i18n.t('backups.protectionActive', { when: formatDateTime(profile.immutable_until * 1000) })}
				{:else}
					{i18n.t('backups.protectionNone')}
				{/if}
			</p>
		</div>
		<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.protectionHint')}</p>
	</div>
	<div class="flex gap-2">
		<Button size="sm" onclick={onsave} disabled={busy}>{i18n.t('common.save')}</Button>
		<Button size="sm" variant="secondary" onclick={oncancel}>{i18n.t('common.cancel')}</Button>
	</div>
</div>
