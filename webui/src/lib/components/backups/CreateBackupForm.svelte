<script lang="ts">
	/**
	 * CreateBackupForm (v3.4 R177-work) — the create-profile configuration
	 * editor of BackupsView. A thin presentational split: every field is
	 * bindable back to BackupsView, which remains the single owner of the
	 * form state, validation, reset and the backup.profile.create RPC.
	 */
	import { Button } from '$lib/components/ui/button';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { FolderOpen } from '@lucide/svelte';
	import type { Subvolume, Filesystem } from '$lib/types';

	type BackupTargetType = 'local' | 's3' | 'sftp' | 'rest' | 'b2';
	type SchedulePreset = 'hourly' | 'daily' | 'weekly' | 'custom';

	let {
		newName = $bindable(''),
		newSources = $bindable(''),
		createTried,
		newTargetType = $bindable<BackupTargetType>('local'),
		newLocalPath = $bindable(''),
		newS3Endpoint = $bindable(''),
		newS3Region = $bindable(''),
		newS3Bucket = $bindable(''),
		newS3Key = $bindable(''),
		newS3Secret = $bindable(''),
		newSftpHost = $bindable(''),
		newSftpUser = $bindable(''),
		newSftpPath = $bindable(''),
		newSftpPort = $bindable(''),
		newRestUrl = $bindable(''),
		newRestUser = $bindable(''),
		newRestPassword = $bindable(''),
		newB2Bucket = $bindable(''),
		newB2BucketId = $bindable(''),
		newB2Id = $bindable(''),
		newB2Key = $bindable(''),
		newTrustedCacert = $bindable(''),
		newPassword = $bindable(''),
		newSchedule = $bindable(''),
		newKeepLast = $bindable(''),
		newKeepDaily = $bindable(''),
		newKeepWeekly = $bindable(''),
		newKeepMonthly = $bindable(''),
		newKeepYearly = $bindable(''),
		schedulePreset,
		selectedSources,
		recoverySources,
		filesystems,
		subvolumes,
		isAdmin,
		requiredFieldCls,
		recoverySourceLabel,
		hasRecoverySource,
		ontoggleSource,
		onApplySchedulePreset,
		onBrowse,
		onCreateSubvolume,
		oncreate
	}: {
		newName?: string;
		newSources?: string;
		createTried: boolean;
		newTargetType?: BackupTargetType;
		newLocalPath?: string;
		newS3Endpoint?: string;
		newS3Region?: string;
		newS3Bucket?: string;
		newS3Key?: string;
		newS3Secret?: string;
		newSftpHost?: string;
		newSftpUser?: string;
		newSftpPath?: string;
		newSftpPort?: string;
		newRestUrl?: string;
		newRestUser?: string;
		newRestPassword?: string;
		newB2Bucket?: string;
		newB2BucketId?: string;
		newB2Id?: string;
		newB2Key?: string;
		newTrustedCacert?: string;
		newPassword?: string;
		newSchedule?: string;
		newKeepLast?: string;
		newKeepDaily?: string;
		newKeepWeekly?: string;
		newKeepMonthly?: string;
		newKeepYearly?: string;
		schedulePreset: SchedulePreset;
		selectedSources: Set<string>;
		recoverySources: { path: string; label: string }[];
		filesystems: Filesystem[];
		subvolumes: Subvolume[];
		isAdmin: boolean;
		requiredFieldCls: (missing: boolean, tried: boolean) => string;
		recoverySourceLabel: (source: { path: string; label: string }) => string;
		hasRecoverySource: (rawSources: string) => boolean;
		ontoggleSource: (path: string) => void;
		onApplySchedulePreset: (preset: SchedulePreset) => void;
		onBrowse: () => void;
		onCreateSubvolume: (filesystem: string, name: string) => void;
		oncreate: () => void;
	} = $props();
</script>

<Card>
	<CardContent class="pt-6 space-y-4">
		<h3 class="text-lg font-semibold">{i18n.t('backups.newProfile')}</h3>

		<div>
			<Label for="bk-name">{i18n.t('backups.name')} {#if !newName && createTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('backups.required')}</span>{/if}</Label>
			<Input id="bk-name" bind:value={newName} placeholder={i18n.t('backups.namePlaceholder')} class="mt-1 max-w-sm {requiredFieldCls(!newName, createTried)}" />
		</div>

		<div>
			<Label>{i18n.t('backups.sources')} {#if !newSources && createTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('backups.required')}</span>{/if}</Label>
			<div class="mt-1 space-y-1">
				{#if isAdmin}
					<!-- Recovery-sensitive host state is Admin-only. The backend
					     enforces the same boundary for direct RPC callers. -->
					{#each recoverySources as source}
						<label class="flex items-center gap-2 text-sm cursor-pointer rounded px-2 py-1 hover:bg-muted/30 {selectedSources.has(source.path) ? 'bg-muted/20' : ''}">
							<input type="checkbox" checked={selectedSources.has(source.path)} onchange={() => ontoggleSource(source.path)} class="rounded border-input" />
							<span class="font-mono text-xs">{source.path}</span>
							<span class="text-xs text-muted-foreground">{recoverySourceLabel(source)}</span>
						</label>
					{/each}
				{/if}
				<!-- Whole-filesystem sources. Useful when the user wants
				     everything under a pool without picking subvolumes
				     individually. -->
				{#each filesystems.filter(f => f.mounted) as fs}
					{@const path = `/fs/${fs.name}`}
					<label class="flex items-center gap-2 text-sm cursor-pointer rounded px-2 py-1 hover:bg-muted/30 {selectedSources.has(path) ? 'bg-muted/20' : ''}">
						<input type="checkbox" checked={selectedSources.has(path)} onchange={() => ontoggleSource(path)} class="rounded border-input" />
						<span class="font-mono text-xs">{path}</span>
						<span class="text-xs text-muted-foreground">{i18n.t('backups.wholeFilesystem')}</span>
					</label>
				{/each}
				<!-- Subvolumes -->
				{#each subvolumes as sv}
					{@const path = `/fs/${sv.filesystem}/${sv.name}`}
					<label class="flex items-center gap-2 text-sm cursor-pointer rounded px-2 py-1 hover:bg-muted/30 {selectedSources.has(path) ? 'bg-muted/20' : ''}">
						<input type="checkbox" checked={selectedSources.has(path)} onchange={() => ontoggleSource(path)} class="rounded border-input" />
						<span class="font-mono text-xs">{path}</span>
					</label>
				{/each}
			</div>
			<div class="mt-2 flex gap-2">
				<Input bind:value={newSources} placeholder={i18n.t(isAdmin ? 'backups.additionalPathsAdmin' : 'backups.additionalPaths')} class="font-mono text-xs" />
				<Button variant="outline" size="sm" onclick={onBrowse} title={i18n.t('backups.browseTitle')}>
					<FolderOpen size={14} class="mr-1" /> {i18n.t('backups.browse')}
				</Button>
			</div>
			{#if hasRecoverySource(newSources)}
				<div class="mt-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning-foreground">
					{i18n.t('backups.recoveryWarning')}
				</div>
			{/if}
		</div>

		<div>
			<Label>{i18n.t('backups.target')}</Label>
			<div class="mt-1 flex w-fit rounded-md border border-border text-xs">
				{#each ['local', 's3', 'sftp', 'rest', 'b2'] as t}
					<button onclick={() => newTargetType = t as BackupTargetType}
						class="px-3 py-1.5 font-medium transition-colors first:rounded-l-md last:rounded-r-md {newTargetType === t ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}"
					>{t.toUpperCase()}</button>
				{/each}
			</div>
		</div>

		{#if newTargetType === 'local'}
			<div>
				<Label for="bk-local-path">{i18n.t('backups.path')}</Label>
				<div class="mt-1 flex gap-2">
					<Input id="bk-local-path" bind:value={newLocalPath} placeholder="/fs/first/backups" class="font-mono" />
					{#if newLocalPath && newLocalPath.match(/^\/fs\/\w+\//)}
						{@const parts = newLocalPath.match(/^\/fs\/(\w+)\/(.+)/)}
						{#if parts}
							<Button size="sm" variant="secondary" onclick={() => onCreateSubvolume(parts[1], parts[2])}>{i18n.t('backups.createSubvolume')}</Button>
						{/if}
					{/if}
				</div>
				{#if filesystems.length > 0 && !newLocalPath}
					<div class="mt-2 flex flex-wrap gap-2">
						{#each filesystems.filter(f => f.mounted) as fs}
							<Button size="xs" variant="secondary" onclick={() => newLocalPath = `/fs/${fs.name}/backups`}>
								/fs/{fs.name}/backups
							</Button>
						{/each}
					</div>
				{/if}
			</div>
		{:else if newTargetType === 's3'}
			<div class="grid grid-cols-2 gap-3">
				<div><Label for="bk-s3-ep">{i18n.t('backups.endpoint')}</Label><Input id="bk-s3-ep" bind:value={newS3Endpoint} placeholder={i18n.t('backups.placeholderS3Endpoint')} class="mt-1 font-mono" /></div>
				<div><Label for="bk-s3-rg">{i18n.t('backups.region')}</Label><Input id="bk-s3-rg" bind:value={newS3Region} placeholder={i18n.t('backups.placeholderS3Region')} class="mt-1 font-mono" /></div>
				<div><Label for="bk-s3-bk">{i18n.t('backups.bucket')}</Label><Input id="bk-s3-bk" bind:value={newS3Bucket} placeholder={i18n.t('backups.placeholderS3Bucket')} class="mt-1 font-mono" /></div>
				<div><Label for="bk-s3-key">{i18n.t('backups.accessKey')}</Label><Input id="bk-s3-key" bind:value={newS3Key} class="mt-1 font-mono" /></div>
				<div><Label for="bk-s3-sec">{i18n.t('backups.secretKey')}</Label><Input id="bk-s3-sec" type="password" bind:value={newS3Secret} class="mt-1 font-mono" /></div>
			</div>
		{:else if newTargetType === 'sftp'}
			<div class="grid grid-cols-4 gap-3">
				<div><Label for="bk-sftp-h">{i18n.t('backups.host')}</Label><Input id="bk-sftp-h" bind:value={newSftpHost} placeholder={i18n.t('backups.placeholderSftpHost')} class="mt-1 font-mono" /></div>
				<div><Label for="bk-sftp-port">{i18n.t('backups.port')}</Label><Input id="bk-sftp-port" type="number" bind:value={newSftpPort} placeholder="22" class="mt-1 font-mono" /></div>
				<div><Label for="bk-sftp-u">{i18n.t('backups.user')}</Label><Input id="bk-sftp-u" bind:value={newSftpUser} placeholder={i18n.t('backups.placeholderSftpUser')} class="mt-1 font-mono" /></div>
				<div><Label for="bk-sftp-p">{i18n.t('backups.path')}</Label><Input id="bk-sftp-p" bind:value={newSftpPath} placeholder="/backups/atnas" class="mt-1 font-mono" /></div>
			</div>
		{:else if newTargetType === 'rest'}
			<div>
				<Label for="bk-rest">{i18n.t('backups.restUrl')}</Label>
				<Input id="bk-rest" bind:value={newRestUrl} placeholder="https://rest-server:8000/atnas" class="mt-1 font-mono" />
				<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.restUrlHelp')}</p>
			</div>
			<div class="grid grid-cols-2 gap-3">
				<div><Label for="bk-rest-user">{i18n.t('backups.username')}</Label><Input id="bk-rest-user" bind:value={newRestUser} placeholder={i18n.t('backups.placeholderRestUser')} class="mt-1 font-mono" /></div>
				<div><Label for="bk-rest-pass">{i18n.t('backups.password')}</Label><Input id="bk-rest-pass" type="password" bind:value={newRestPassword} class="mt-1 font-mono" /></div>
			</div>
		{:else if newTargetType === 'b2'}
			<div class="grid grid-cols-2 gap-3">
				<div><Label for="bk-b2-bk">{i18n.t('backups.bucketName')}</Label><Input id="bk-b2-bk" bind:value={newB2Bucket} class="mt-1 font-mono" /></div>
				<div><Label for="bk-b2-bkid">{i18n.t('backups.bucketId')}</Label><Input id="bk-b2-bkid" bind:value={newB2BucketId} class="mt-1 font-mono" /></div>
				<div><Label for="bk-b2-id">{i18n.t('backups.applicationKeyId')}</Label><Input id="bk-b2-id" bind:value={newB2Id} class="mt-1 font-mono" /></div>
				<div><Label for="bk-b2-key">{i18n.t('backups.applicationKey')}</Label><Input id="bk-b2-key" type="password" bind:value={newB2Key} class="mt-1 font-mono" /></div>
			</div>
			<p class="text-xs text-muted-foreground">{i18n.t('backups.b2Help')}</p>
		{/if}

		{#if newTargetType === 'rest' || newTargetType === 's3' || newTargetType === 'b2'}
			<div>
				<Label for="bk-cacert">{i18n.t('backups.trustedCa')} <span class="text-xs font-normal text-muted-foreground">{i18n.t('backups.optional')}</span></Label>
				<textarea id="bk-cacert" bind:value={newTrustedCacert}
					placeholder={'-----BEGIN CERTIFICATE-----\nMIID…\n-----END CERTIFICATE-----'}
					rows="5"
					class="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs"></textarea>
				<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.trustedCaHelp')}</p>
			</div>
		{/if}

		<div>
			<Label for="bk-pass">{i18n.t('backups.encryptionPassword')} {#if !newPassword && createTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('backups.required')}</span>{/if}</Label>
			<Input id="bk-pass" type="password" bind:value={newPassword} placeholder={i18n.t('backups.encryptionPasswordPlaceholder')} class="mt-1 {requiredFieldCls(!newPassword, createTried)}" />
			<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.encryptionPasswordHelp')}</p>
		</div>

		<div>
			<Label>{i18n.t('backups.schedule')}</Label>
			<div class="mt-1 flex w-fit rounded-md border border-border text-xs">
				{#each [['hourly', 'backups.schedHourly'], ['daily', 'backups.schedDaily'], ['weekly', 'backups.schedWeekly'], ['custom', 'backups.schedCustom']] as [val, labelKey]}
					<button onclick={() => onApplySchedulePreset(val as SchedulePreset)}
						class="px-3 py-1.5 font-medium transition-colors first:rounded-l-md last:rounded-r-md {schedulePreset === val ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}"
					>{i18n.t(labelKey)}</button>
				{/each}
			</div>
			{#if schedulePreset === 'custom'}
				<Input bind:value={newSchedule} placeholder={i18n.t('backups.schedulePlaceholder')} class="mt-2 max-w-md font-mono" />
				<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.scheduleHelp')}</p>
			{:else if newSchedule}
				<p class="mt-2 text-xs text-muted-foreground font-mono">{newSchedule}</p>
			{/if}
		</div>

		<div>
			<Label>{i18n.t('backups.retention')}</Label>
			<div class="mt-1 grid grid-cols-5 gap-3">
				<div><label for="bk-kl" class="text-xs text-muted-foreground">{i18n.t('backups.keepLast')}</label><Input id="bk-kl" type="number" bind:value={newKeepLast} class="mt-1" /></div>
				<div><label for="bk-kd" class="text-xs text-muted-foreground">{i18n.t('backups.keepDaily')}</label><Input id="bk-kd" type="number" bind:value={newKeepDaily} class="mt-1" /></div>
				<div><label for="bk-kw" class="text-xs text-muted-foreground">{i18n.t('backups.keepWeekly')}</label><Input id="bk-kw" type="number" bind:value={newKeepWeekly} class="mt-1" /></div>
				<div><label for="bk-km" class="text-xs text-muted-foreground">{i18n.t('backups.keepMonthly')}</label><Input id="bk-km" type="number" bind:value={newKeepMonthly} class="mt-1" /></div>
				<div><label for="bk-ky" class="text-xs text-muted-foreground">{i18n.t('backups.keepYearly')}</label><Input id="bk-ky" type="number" bind:value={newKeepYearly} class="mt-1" /></div>
			</div>
		</div>

		<!-- Stays enabled so clicking Create triggers the amber decoration
		     on whichever required field is missing. The handler validates
		     before calling the server. -->
		<Button onclick={oncreate}>{i18n.t('common.create')}</Button>
	</CardContent>
</Card>
