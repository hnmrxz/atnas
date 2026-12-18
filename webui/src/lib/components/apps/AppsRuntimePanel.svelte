<script lang="ts">
	/**
	 * AppsRuntimePanel (v3.4 R188-work) — the Runtime tab content wrapper of
	 * AppsView: runtime storage/maintenance summary, appdata relocation,
	 * Compose startup order, Docker networks and registry credentials.
	 * Presentational split only: all state, requests, confirmations and RPC
	 * remain owned by AppsView.
	 */
	import { Button } from '$lib/components/ui/button';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { i18n } from '$lib/i18n/i18n.svelte';

	let {
		status,
		showRuntimeDetails = $bindable(false),
		filesystems,
		appdataRelocate,
		appdataTargetFs = $bindable(''),
		composeStacks,
		startupOf,
		startupBusy,
		appNetworks,
		canManageRegistryCredentials,
		registryCredentials,
		onPruneDocker,
		onManageServices,
		onRelocateAppdata,
		onSetComposeStartup,
		onOpenNetCreate,
		onRemoveNetwork,
		onOpenRegistryCredentialForm,
		onRemoveRegistryCredential
	}: {
		status: any;
		showRuntimeDetails?: boolean;
		filesystems: any[];
		appdataRelocate: any;
		appdataTargetFs?: string;
		composeStacks: any[];
		startupOf: (name: string) => any;
		startupBusy: string | null;
		appNetworks: any[];
		canManageRegistryCredentials: boolean;
		registryCredentials: any[];
		onPruneDocker: () => void;
		onManageServices: () => void;
		onRelocateAppdata: () => void;
		onSetComposeStartup: (name: string, managed: boolean, order: number, delaySecs: number) => void;
		onOpenNetCreate: () => void;
		onRemoveNetwork: (network: any) => void;
		onOpenRegistryCredentialForm: (credential?: any) => void;
		onRemoveRegistryCredential: (credential: any) => void;
	} = $props();
</script>

<!-- Runtime surface: every engine-wide capability the old page carried,
     kept but no longer stacked under the gallery. -->
<div class="grid grid-cols-1 gap-3 lg:grid-cols-2">
	<Card>
		<CardContent class="py-4">
			<div class="mb-2 flex items-center justify-between">
				<h4 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
					{i18n.t('apps.storage')}
				</h4>
				<Button
					size="xs"
					variant="ghost"
					onclick={() => (showRuntimeDetails = !showRuntimeDetails)}
				>
					{showRuntimeDetails ? i18n.t('apps.hideDetails') : i18n.t('common.details')}
				</Button>
			</div>
			<div class="space-y-1 text-sm">
				<div class="flex justify-between gap-2">
					<span class="text-muted-foreground">{i18n.t('apps.path')}</span>
					<code class="text-xs">{status?.storage_path ?? i18n.t('apps.notConfigured')}</code>
				</div>
				<div class="flex justify-between gap-2">
					<span class="text-muted-foreground">{i18n.t('apps.colStatus')}</span>
					<span>{i18n.t(status?.storage_ok ? 'apps.ok' : 'apps.notAvailable')}</span>
				</div>
				{#if showRuntimeDetails}
					<div class="flex justify-between gap-2">
						<span class="text-muted-foreground">{i18n.t('apps.stablePath')}</span>
						<code class="text-xs">/appdata</code>
					</div>
					<div class="flex justify-between gap-2">
						<span class="text-muted-foreground">{i18n.t('apps.livesOn')}</span>
						<code class="text-xs">{status?.appdata_path ?? i18n.t('apps.appdataNotSetUp')}</code>
					</div>
					{#if status?.appdata_path && !status.appdata_ok}
						<p class="text-xs text-destructive-foreground">{i18n.t('apps.appdataUnresolved')}</p>
					{/if}
				{/if}
			</div>
		</CardContent>
	</Card>

	<Card>
		<CardContent class="py-4">
			<h4 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
				{i18n.t('apps.maintenance')}
			</h4>
			<div class="flex flex-col gap-2">
				<div><Button size="sm" variant="outline" onclick={onPruneDocker}>{i18n.t('apps.cleanupUnusedImages')}</Button></div>
				<div class="flex items-center gap-2 text-sm text-muted-foreground">
					<span>{i18n.t('apps.manageIn')}</span>
					<Button size="sm" onclick={onManageServices}>{i18n.t('apps.services')}</Button>
				</div>
			</div>
		</CardContent>
	</Card>
</div>

<!-- Appdata relocation (#436) -->
<Card class="mt-3">
	<CardContent class="py-4">
		<h4 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
			{i18n.t('apps.appdata')}
		</h4>
		{#if appdataRelocate?.running}
			<div class="rounded-md bg-secondary/50 px-2 py-1.5 text-xs">
				<span class="mr-1 inline-block h-2 w-2 animate-pulse rounded-full bg-warning"></span>
				{i18n.t('apps.relocatingTo', {
					fs: appdataRelocate.target_fs,
					phase: appdataRelocate.phase.replace('_', ' ')
				})}
				{#if appdataRelocate.affected_apps.length}
					<div class="mt-0.5 text-muted-foreground">
						{i18n.t('apps.appsPaused', { names: appdataRelocate.affected_apps.join(', ') })}
					</div>
				{/if}
			</div>
		{:else}
			{#if appdataRelocate?.phase === 'failed'}
				<p class="text-xs text-destructive-foreground">
					{i18n.t('apps.relocationFailed', { error: appdataRelocate.error ?? '' })}
				</p>
			{:else if appdataRelocate?.phase === 'done'}
				<p class="text-xs text-success-foreground">
					{i18n.t('apps.movedOldCopyLeft', { path: appdataRelocate.old_path ?? '' })}{#if appdataRelocate.error} {appdataRelocate.error}{/if}
				</p>
			{/if}
			{#if status?.appdata_path}
				{@const currentFs = status.appdata_path.match(/^\/fs\/([^/]+)\//)?.[1]}
				{@const targets = filesystems.filter((f) => f.name !== currentFs)}
				{#if targets.length > 0}
					<div class="flex items-center gap-2">
						<select
							bind:value={appdataTargetFs}
							class="h-8 flex-1 rounded-md border border-input bg-transparent px-2 text-xs"
						>
							<option value="">{i18n.t('apps.moveToFilesystem')}</option>
							{#each targets as f (f.name)}<option value={f.name}>{f.name}</option>{/each}
						</select>
						<Button size="sm" variant="outline" disabled={!appdataTargetFs} onclick={onRelocateAppdata}>
							{i18n.t('apps.relocate')}
						</Button>
					</div>
				{/if}
			{/if}
			<p class="mt-2 text-xs text-muted-foreground">{i18n.t('apps.appdataBindHint')}</p>
		{/if}
	</CardContent>
</Card>

<!-- Compose startup order (#437) -->
{#if composeStacks.length > 0}
	<div class="mt-4">
		<h3 class="mb-1 text-base font-semibold">{i18n.t('apps.composeStartupOrder')}</h3>
		<p class="mb-2 max-w-3xl text-xs text-muted-foreground">{i18n.t('apps.composeStartupHelp')}</p>
		<table class="w-full max-w-3xl text-sm">
			<thead>
				<tr>
					<th class="border-b-2 border-border p-2 text-left text-xs uppercase text-muted-foreground">
						{i18n.t('apps.colManaged')}
					</th>
					<th class="border-b-2 border-border p-2 text-left text-xs uppercase text-muted-foreground">
						{i18n.t('apps.colStack')}
					</th>
					<th class="border-b-2 border-border p-2 text-right text-xs uppercase text-muted-foreground">
						{i18n.t('apps.colOrder')}
					</th>
					<th class="border-b-2 border-border p-2 text-right text-xs uppercase text-muted-foreground">
						{i18n.t('apps.colDelay')}
					</th>
				</tr>
			</thead>
			<tbody>
				{#each composeStacks.map((a) => startupOf(a.name)).sort((x, y) => (x.managed === y.managed ? x.order - y.order || x.name.localeCompare(y.name) : x.managed ? -1 : 1)) as e (e.name)}
					<tr class="border-b border-border {e.managed ? '' : 'text-muted-foreground'}">
						<td class="p-2">
							<input
								type="checkbox"
								class="h-4 w-4"
								checked={e.managed}
								disabled={startupBusy === e.name}
								onchange={(ev) => onSetComposeStartup(e.name, (ev.target as HTMLInputElement).checked, e.order, e.delay_secs)}
							/>
						</td>
						<td class="p-2 font-medium">{e.name}</td>
						<td class="p-2 text-right">
							<input
								type="number"
								min="0"
								class="h-8 w-20 rounded-md border border-input bg-transparent px-2 text-right text-sm disabled:opacity-50"
								value={e.order}
								disabled={!e.managed || startupBusy === e.name}
								onchange={(ev) => onSetComposeStartup(e.name, true, Number((ev.target as HTMLInputElement).value), e.delay_secs)}
							/>
						</td>
						<td class="p-2 text-right">
							<input
								type="number"
								min="0"
								max="300"
								class="h-8 w-20 rounded-md border border-input bg-transparent px-2 text-right text-sm disabled:opacity-50"
								value={e.delay_secs}
								disabled={!e.managed || startupBusy === e.name}
								onchange={(ev) => onSetComposeStartup(e.name, true, e.order, Number((ev.target as HTMLInputElement).value))}
							/>
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{/if}

<!-- Docker networks (#435 / #438) -->
{#if status?.running}
	<div class="mt-6">
		<div class="flex items-center justify-between">
			<h3 class="text-base font-semibold">{i18n.t('apps.networks')}</h3>
			<Button size="xs" variant="outline" onclick={onOpenNetCreate}>{i18n.t('apps.createNetwork')}</Button>
		</div>
		{#if appNetworks.length === 0}
			<p class="mt-1 text-xs text-muted-foreground">{i18n.t('apps.noManagedNetworks')}</p>
		{:else}
			<table class="mt-2 w-full text-sm">
				<thead>
					<tr class="text-left text-xs uppercase text-muted-foreground">
						<th class="p-2">{i18n.t('apps.colName')}</th>
						<th class="p-2">{i18n.t('apps.colDriver')}</th>
						<th class="p-2">{i18n.t('apps.colParent')}</th>
						<th class="p-2">{i18n.t('apps.colSubnet')}</th>
						<th class="p-2">{i18n.t('apps.colAttached')}</th>
						<th class="p-2"></th>
					</tr>
				</thead>
				<tbody>
					{#each appNetworks as n (n.name)}
						<tr class="border-t border-border/40">
							<td class="p-2 font-mono">
								{n.name}{#if !n.exists}
									<span class="text-warning-foreground" title={i18n.t('apps.missingFromDockerTitle')}>
										{i18n.t('apps.missingFromDocker')}
									</span>
								{/if}
							</td>
							<td class="p-2">{n.driver}</td>
							<td class="p-2 font-mono">{n.parent ?? '—'}{#if n.vlan}.{n.vlan}{/if}</td>
							<td class="p-2 font-mono">{n.subnet ?? '—'}</td>
							<td class="p-2">{n.attached_apps.length > 0 ? n.attached_apps.join(', ') : '—'}</td>
							<td class="p-2 text-right">
								<div class="flex items-center justify-end gap-2">
									{#if !n.managed}
										<span class="text-xs text-muted-foreground" title={i18n.t('apps.externalTitle')}>
											{i18n.t('apps.external')}
										</span>
									{/if}
									{#if n.name !== 'bridge'}
										<Button
											size="xs"
											variant="ghost"
											disabled={n.attached_apps.length > 0}
											title={n.attached_apps.length > 0 ? i18n.t('apps.detachAllFirst') : i18n.t('apps.removeNetwork')}
											onclick={() => onRemoveNetwork(n)}
										>{i18n.t('common.remove')}</Button>
									{/if}
								</div>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		{/if}
	</div>
{/if}

<!-- Named registry credentials are Admin-only. -->
{#if canManageRegistryCredentials}
	<div class="mt-6">
		<div class="mb-2 flex items-center justify-between">
			<div>
				<h3 class="text-base font-semibold">{i18n.t('apps.registryLoginsTitle')}</h3>
				<p class="text-xs text-muted-foreground">{i18n.t('apps.registryLoginsHelp')}</p>
			</div>
			<Button size="sm" variant="outline" onclick={() => onOpenRegistryCredentialForm()}>
				{i18n.t('apps.addLogin')}
			</Button>
		</div>
		{#if registryCredentials.length === 0}
			<p class="text-sm text-muted-foreground">{i18n.t('apps.noRegistries')}</p>
		{:else}
			<div class="max-w-3xl overflow-x-auto">
				<table class="w-full text-sm">
					<thead>
						<tr class="text-left text-xs uppercase text-muted-foreground">
							<th class="p-2">{i18n.t('apps.colLabel')}</th>
							<th class="p-2">{i18n.t('apps.colRegistry')}</th>
							<th class="p-2">{i18n.t('apps.colUsername')}</th>
							<th class="p-2"></th>
						</tr>
					</thead>
					<tbody>
						{#each registryCredentials as credential (credential.id)}
							<tr class="border-t border-border/40">
								<td class="p-2 font-medium">{credential.label}</td>
								<td class="p-2 font-mono">{credential.registry}</td>
								<td class="p-2">{credential.username}</td>
								<td class="p-2 text-right">
									<Button size="xs" variant="ghost" onclick={() => onOpenRegistryCredentialForm(credential)}>
										{i18n.t('apps.edit')}
									</Button>
									<Button size="xs" variant="ghost" onclick={() => onRemoveRegistryCredential(credential)}>
										{i18n.t('common.remove')}
									</Button>
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</div>
{/if}
