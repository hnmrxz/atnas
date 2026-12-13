<script lang="ts">
	import { getClient } from '$lib/client';
	import { withToast } from '$lib/toast.svelte';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { Card, CardContent } from '$lib/components/ui/card';
	import type { SmbGroup } from '$lib/types';
	import { smb } from '$lib/sharing/smb.svelte';
	import { requiredFieldCls } from '$lib/utils';
	import { i18n } from '$lib/i18n/i18n.svelte';

	interface Props {
		name: string;
		guestOk: boolean;
		readOnly: boolean;
		validUsers: string[];
		timeMachine: boolean;
		maxSizeGib: number | null;
		canMutateIdentities: boolean;
	}
	let {
		name = $bindable(),
		guestOk = $bindable(),
		readOnly = $bindable(),
		validUsers = $bindable(),
		timeMachine = $bindable(),
		maxSizeGib = $bindable(),
		canMutateIdentities,
	}: Props = $props();

	const client = getClient();

	// Inline user/group creation flow lives in the component because
	// these fields are only meaningful while the SMB step of the wizard
	// is open. Hoisting them onto the page would leak them across
	// protocol switches.
	let showInlineUserCreate = $state(false);
	let inlineUsername = $state('');
	let inlinePassword = $state('');
	let inlinePasswordConfirm = $state('');
	let inlineGroups: string[] = $state([]);
	let showInlineGroupCreate = $state(false);
	let inlineGroupName = $state('');

	// Per-form "tried" flags — defer amber required-field decoration
	// until each submit button is clicked at least once.
	let createUserTried = $state(false);
	let createGroupTried = $state(false);

	async function createInlineGroup() {
		if (!canMutateIdentities) return;
		if (!inlineGroupName.trim()) { createGroupTried = true; return; }
		createGroupTried = false;
		await withToast(
			() => client.call('smb.group.create', { name: inlineGroupName.trim() }),
			i18n.t('sharing.smb.groupCreated', { name: inlineGroupName })
		);
		smb.groups = await client.call<SmbGroup[]>('smb.group.list');
		inlineGroups = [...inlineGroups, inlineGroupName.trim()];
		inlineGroupName = '';
		showInlineGroupCreate = false;
	}

	async function createInlineUser() {
		if (!canMutateIdentities) return;
		if (!inlineUsername || !inlinePassword || !inlinePasswordConfirm) { createUserTried = true; return; }
		if (inlinePassword !== inlinePasswordConfirm) { createUserTried = true; return; }
		createUserTried = false;
		const ok = await withToast(
			() => client.call('smb.user.create', { username: inlineUsername, password: inlinePassword }),
			i18n.t('sharing.smb.userCreated', { name: inlineUsername })
		);
		if (ok !== undefined) {
			for (const g of inlineGroups) {
				await client.call('smb.group.add_member', { group: g, user: inlineUsername }).catch(() => {});
			}
			validUsers = [...validUsers, inlineUsername];
			smb.systemUsers = [...smb.systemUsers, { username: inlineUsername, uid: 0 }];
			showInlineUserCreate = false;
			inlineUsername = ''; inlinePassword = ''; inlinePasswordConfirm = ''; inlineGroups = [];
		}
	}
</script>

<div class="mb-4">
	<Label>{i18n.t('sharing.smb.shareName')}</Label>
	<Input bind:value={name} placeholder="documents" class="mt-1" />
</div>
<div class="mb-4">
	<label class="flex items-center gap-2 text-sm cursor-pointer">
		<input
			type="checkbox"
			bind:checked={timeMachine}
			onchange={() => { if (timeMachine) { guestOk = false; readOnly = false; } }}
			class="rounded border-input" />
		{i18n.t('sharing.smb.timeMachineOption')}
	</label>
	{#if timeMachine}
		<div class="mt-2 ml-6 space-y-2">
			<div class="flex items-center gap-2 text-sm">
				<Label class="font-normal">{i18n.t('sharing.smb.maxSizeGib')}</Label>
				<input
					type="number"
					min="1"
					placeholder={i18n.t('sharing.smb.unlimited')}
					value={maxSizeGib ?? ''}
					oninput={(e) => {
						const v = (e.target as HTMLInputElement).value;
						maxSizeGib = v === '' ? null : Number(v);
					}}
					class="h-8 w-32 rounded-md border border-input bg-transparent px-2 text-sm" />
			</div>
			<p class="text-xs text-muted-foreground">
				{i18n.t('sharing.smb.timeMachineNote')}
			</p>
		</div>
	{/if}
</div>
{#if !timeMachine}
	<div class="mb-4 flex gap-4">
		<label class="flex items-center gap-2 text-sm cursor-pointer">
			<input type="checkbox" bind:checked={guestOk} class="rounded border-input" />
			{i18n.t('sharing.smb.allowGuests')}
		</label>
		<label class="flex items-center gap-2 text-sm cursor-pointer">
			<input type="checkbox" bind:checked={readOnly} class="rounded border-input" />
			{i18n.t('sharing.smb.readOnly')}
		</label>
	</div>
{/if}
{#if !guestOk}
	<div class="mb-4">
		<Label>{i18n.t('sharing.smb.allowedUsersGroups')}</Label>
		<p class="mt-1 mb-3 text-xs text-muted-foreground">{i18n.t('sharing.smb.leaveEmptyAllUsers')}</p>

		{#if validUsers.length > 0}
			<div class="mb-3 rounded-md border border-green-500/30 bg-green-500/5 p-3">
				<p class="mb-2 text-[0.65rem] font-semibold uppercase tracking-wide text-success-foreground/70">{i18n.t('sharing.smb.hasAccess')}</p>
				<div class="flex flex-wrap gap-2">
					{#each validUsers as entry}
						<span class="flex items-center gap-1 rounded-md border border-green-500/30 bg-green-500/10 px-2 py-1 text-xs">
							{entry}
							<button class="ml-1 text-muted-foreground hover:text-destructive-foreground" onclick={() => { validUsers = validUsers.filter(u => u !== entry); }}>&times;</button>
						</span>
					{/each}
				</div>
			</div>
		{/if}

		{#if smb.systemUsers.some(u => !validUsers.includes(u.username)) || smb.groups.some(g => !validUsers.includes(`@${g.name}`))}
			<div class="mb-3 rounded-md border border-border p-3">
				<p class="mb-2 text-[0.65rem] font-semibold uppercase tracking-wide text-muted-foreground">{i18n.t('sharing.smb.clickToAdd')}</p>
				<div class="flex flex-wrap gap-2">
					{#each smb.systemUsers.filter(u => !validUsers.includes(u.username)) as user}
						<Button size="xs" variant="secondary" onclick={() => { validUsers = [...validUsers, user.username]; }}>
							{user.username}
						</Button>
					{/each}
					{#each smb.groups.filter(g => !validUsers.includes(`@${g.name}`)) as group}
						<Button size="xs" variant="secondary" class="text-info-foreground" onclick={() => { validUsers = [...validUsers, `@${group.name}`]; }}>
							@{group.name}
						</Button>
					{/each}
				</div>
			</div>
		{/if}
		{#if showInlineUserCreate}
			<Card class="mt-3 max-w-md">
				<CardContent class="pt-4">
					<h3 class="mb-4 text-lg font-semibold">{i18n.t('sharing.smb.newSystemUser')}</h3>
					{@const inlinePwMismatch = !!inlinePasswordConfirm && inlinePassword !== inlinePasswordConfirm}
					<div class="mb-4">
						<Label for="inline-username">{i18n.t('sharing.smb.username')} {#if !inlineUsername && createUserTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('sharing.panel.required')}</span>{/if}</Label>
						<Input id="inline-username" bind:value={inlineUsername} placeholder="johndoe" autocomplete="off" class="mt-1 {requiredFieldCls(!inlineUsername, createUserTried)}" />
					</div>
					<div class="mb-4">
						<Label for="inline-password">{i18n.t('sharing.smb.password')} {#if !inlinePassword && createUserTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('sharing.panel.required')}</span>{/if}</Label>
						<Input id="inline-password" type="password" bind:value={inlinePassword} autocomplete="new-password" class="mt-1 {requiredFieldCls(!inlinePassword, createUserTried)}" />
					</div>
					<div class="mb-4">
						<Label for="inline-password-confirm">{i18n.t('sharing.smb.confirmPassword')} {#if !inlinePasswordConfirm && createUserTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('sharing.panel.required')}</span>{/if}</Label>
						<Input id="inline-password-confirm" type="password" bind:value={inlinePasswordConfirm} autocomplete="new-password" class="mt-1 {requiredFieldCls(!inlinePasswordConfirm, createUserTried) || requiredFieldCls(inlinePwMismatch)}" />
						{#if inlinePwMismatch}
							<span class="mt-1 block text-xs text-destructive-foreground">{i18n.t('sharing.smb.passwordMismatch')}</span>
						{/if}
					</div>
					<div class="mb-4">
						<Label>{i18n.t('sharing.smb.addToGroups')}</Label>
						<div class="mt-1 flex flex-wrap gap-2">
							{#each smb.groups as group}
								<label class="flex items-center gap-1.5 text-sm cursor-pointer rounded border border-border px-2 py-1 hover:bg-muted/30">
									<input type="checkbox" class="rounded border-input"
										onchange={(e) => {
											const checked = (e.target as HTMLInputElement).checked;
											if (checked) inlineGroups = [...inlineGroups, group.name];
											else inlineGroups = inlineGroups.filter(g => g !== group.name);
										}}
										checked={inlineGroups.includes(group.name)}
									/>
									{group.name}
								</label>
							{/each}
							{#if showInlineGroupCreate}
								<div class="flex items-center gap-1.5">
									<Input bind:value={inlineGroupName} placeholder={i18n.t('sharing.smb.groupNamePlaceholder')} class="h-7 w-32 text-xs {requiredFieldCls(!inlineGroupName.trim(), createGroupTried)}" />
									<Button size="xs" onclick={createInlineGroup}>{i18n.t('common.create')}</Button>
									<Button size="xs" variant="secondary" onclick={() => { showInlineGroupCreate = false; createGroupTried = false; }}>{i18n.t('common.cancel')}</Button>
								</div>
							{:else}
								<Button size="sm" onclick={() => showInlineGroupCreate = true}>{i18n.t('sharing.smb.createGroup')}</Button>
							{/if}
						</div>
					</div>
					<div class="flex gap-2">
						<Button onclick={createInlineUser} disabled={inlinePwMismatch}>
							{i18n.t('sharing.smb.createAndAdd')}
						</Button>
						<Button variant="secondary" onclick={() => { showInlineUserCreate = false; createUserTried = false; }}>{i18n.t('common.cancel')}</Button>
					</div>
				</CardContent>
			</Card>
		{:else if canMutateIdentities}
			<div class="mt-2 flex gap-2">
				<Button size="sm" onclick={() => showInlineUserCreate = true}>{i18n.t('sharing.smb.createSystemUser')}</Button>
			</div>
		{/if}
	</div>
{/if}
