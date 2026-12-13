<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import SortTh from '$lib/components/SortTh.svelte';
	import { requiredFieldCls } from '$lib/utils';
	import { validateAddressForFamily } from '$lib/network';
	import ListenAddressPicker from '$lib/components/ListenAddressPicker.svelte';
	import { rdma } from '$lib/sharing/rdma.svelte';
	import {
		nvme,
		nvmeToggleSort,
		nvmeRemove,
		nvmeAddNamespace,
		nvmeRemoveNamespace,
		nvmeRepairNamespace,
		nvmeAddPort,
		nvmeRemovePort,
		nvmeAddHost,
		nvmeRemoveHost,
		nvmeLoadSubvolumes,
	} from '$lib/sharing/nvmeof.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';

	let { isAdmin = false }: { isAdmin?: boolean } = $props();

	$effect(() => {
		if (nvme.addNsSubsys || nvme.repairNsSubsys) nvmeLoadSubvolumes();
	});

	// Per-form "tried" flags — defer amber required-field decoration
	// until each submit button is clicked at least once.
	let addNsTried = $state(false);
	let addHostTried = $state(false);

	async function nvmeAddNamespaceGuarded() {
		if (!nvme.addNsDevice) { addNsTried = true; return; }
		addNsTried = false;
		await nvmeAddNamespace();
	}
	function startRepairNamespace(subsystemId: string, nsid: number) {
		nvme.repairNsSubsys = subsystemId;
		nvme.repairNsId = nsid;
		nvme.repairNsDevice = '';
	}
	async function nvmeAddHostGuarded() {
		if (!nvme.addHostNqn) { addHostTried = true; return; }
		addHostTried = false;
		await nvmeAddHost();
	}

	// Per-port-add cross-validation: family selector + address text
	// input were independent before — operator could pick `ipv6` and
	// type a v4 address (or vice versa), the engine would reject with
	// a generic configfs EINVAL. Now we preflight with the same
	// per-family check as the rest of the network forms.
	let addPortTried = $state(false);
	const addPortAddrError = $derived(
		validateAddressForFamily(
			nvme.addPortFamily === 'ipv6' ? 'ipv6' : 'ipv4',
			nvme.addPortAddr,
		),
	);
	async function nvmeAddPortGuarded() {
		if (!nvme.addPortAddr || addPortAddrError) { addPortTried = true; return; }
		addPortTried = false;
		await nvmeAddPort();
	}

	const nvmeFiltered = $derived(
		nvme.search.trim()
			? nvme.subsystems.filter(s => s.nqn.toLowerCase().includes(nvme.search.toLowerCase()))
			: nvme.subsystems
	);

	const nvmeSorted = $derived.by(() => {
		return [...nvmeFiltered].sort((a, b) => {
			const cmp = a.nqn.localeCompare(b.nqn);
			return nvme.sortDir === 'asc' ? cmp : -cmp;
		});
	});
</script>

<div class="mb-4 flex items-center gap-3">
	<Input bind:value={nvme.search} placeholder={i18n.t('common.search')} class="h-9 w-48" />
</div>

{#if nvme.loading}
	<p class="text-muted-foreground">{i18n.t('sharing.panel.loading')}</p>
{:else if nvme.subsystems.length === 0}
	<p class="text-muted-foreground">{i18n.t('sharing.panel.noShares')}</p>
{:else}
	<table class="w-full text-sm">
		<thead>
			<tr>
				<SortTh label="NQN" active={true} dir={nvme.sortDir} onclick={nvmeToggleSort} />
				<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('sharing.panel.colSummary')}</th>
				<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground w-px whitespace-nowrap">{i18n.t('sharing.panel.colActions')}</th>
			</tr>
		</thead>
		<tbody>
			{#each nvmeSorted as subsys}
				<tr class="border-b border-border cursor-pointer hover:bg-muted/30 transition-colors" onclick={() => nvme.expanded[subsys.id] = !nvme.expanded[subsys.id]}>
					<td class="p-3">
						<span class="font-mono text-sm font-semibold">{subsys.nqn}</span>
					</td>
					<td class="p-3 text-xs text-muted-foreground">
						{i18n.t(subsys.namespaces.length !== 1 ? 'sharing.nvmeof.namespaceMany' : 'sharing.nvmeof.namespaceOne', { count: subsys.namespaces.length })}
						&middot; {i18n.t(subsys.ports.length !== 1 ? 'sharing.nvmeof.portMany' : 'sharing.nvmeof.portOne', { count: subsys.ports.length })}
						&middot; {subsys.allow_any_host ? i18n.t('sharing.nvmeof.anyHost') : i18n.t(subsys.allowed_hosts.length !== 1 ? 'sharing.nvmeof.allowedHostMany' : 'sharing.nvmeof.allowedHostOne', { count: subsys.allowed_hosts.length })}
						{#if subsys.namespaces.some(ns => ns.backing_volume_unresolved)}<Badge variant="secondary" class="ml-2 border-amber-500/50 text-warning-foreground">{i18n.t('sharing.panel.repairRequired')}</Badge>{/if}
					</td>
					<td class="p-3" onclick={(e) => e.stopPropagation()}>
						<div class="flex gap-2">
							<Button variant="secondary" size="xs" onclick={() => nvme.expanded[subsys.id] = !nvme.expanded[subsys.id]}>
								{nvme.expanded[subsys.id] ? i18n.t('sharing.panel.hide') : i18n.t('common.details')}
							</Button>
							<Button variant="destructive" size="xs" onclick={() => nvmeRemove(subsys.id)}>{i18n.t('common.delete')}</Button>
						</div>
					</td>
				</tr>
				{#if nvme.expanded[subsys.id]}
					<tr class="border-b border-border bg-secondary/20">
						<td colspan="3" class="px-4 py-4">
							<div class="space-y-4">
								<!-- Namespaces -->
								<div>
									<h4 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{i18n.t('sharing.nvmeof.namespacesHeading')}</h4>
									{#if subsys.namespaces.length === 0}
										<p class="text-xs text-muted-foreground">{i18n.t('sharing.nvmeof.noNamespaces')}</p>
									{:else}
										<div class="space-y-1">
											{#each subsys.namespaces as ns}
												<div class="rounded bg-secondary/50 px-2 py-1.5">
													<div class="flex items-center gap-3">
													<div class="text-sm">
														<span class="font-mono text-xs font-semibold">NSID {ns.nsid}</span>
														<span class="ml-2 text-muted-foreground">{ns.device_path}</span>
														<Badge variant={ns.enabled ? 'default' : 'secondary'} class="ml-2 text-[0.6rem]">{ns.enabled ? i18n.t('sharing.nvmeof.active') : i18n.t('sharing.nvmeof.off')}</Badge>
													</div>
													{#if ns.backing_volume_unresolved}
														<Badge variant="secondary" class="border-amber-500/50 text-warning-foreground">{i18n.t('sharing.panel.backingUnresolved')}</Badge>
														{#if isAdmin}<Button variant="outline" size="xs" onclick={() => startRepairNamespace(subsys.id, ns.nsid)}>{i18n.t('sharing.panel.reconnect')}</Button>{/if}
													{/if}
													<Button variant="destructive" size="xs" onclick={() => nvmeRemoveNamespace(subsys.id, ns.nsid)}>{i18n.t('common.remove')}</Button>
													</div>
													{#if ns.backing_volume_unresolved && !isAdmin}
														<p class="mt-2 text-xs text-warning-foreground">{i18n.t('sharing.nvmeof.adminReconnectNamespace')}</p>
													{:else if nvme.repairNsSubsys === subsys.id && nvme.repairNsId === ns.nsid}
														<div class="mt-2 flex items-center gap-2 border-t border-border pt-2">
															<select bind:value={nvme.repairNsDevice} class="h-8 min-w-72 rounded-md border border-input bg-background px-2 text-xs">
																<option value="">{i18n.t('sharing.panel.selectOriginalBlock')}</option>
																{#each nvme.blockSubvolumes as sv}<option value={sv.block_device}>{sv.filesystem}/{sv.name} ({sv.block_device})</option>{/each}
															</select>
															<Button size="xs" disabled={!nvme.repairNsDevice} onclick={nvmeRepairNamespace}>{i18n.t('sharing.panel.reconnect')}</Button>
															<Button size="xs" variant="ghost" onclick={() => { nvme.repairNsSubsys = ''; nvme.repairNsDevice = ''; }}>{i18n.t('common.cancel')}</Button>
														</div>
													{/if}
												</div>
											{/each}
										</div>
									{/if}
									{#if nvme.addNsSubsys === subsys.id}
										<div class="mt-3 rounded border p-3">
											<div class="mb-2">
												<Label class="text-xs">{i18n.t('sharing.nvmeof.blockDevice')} {#if !nvme.addNsDevice && addNsTried}<span class="text-warning-foreground">{i18n.t('sharing.panel.required')}</span>{/if}</Label>
												<select bind:value={nvme.addNsDevice} class="mt-1 h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs {requiredFieldCls(!nvme.addNsDevice, addNsTried)}">
													<option value="">{i18n.t('sharing.panel.select')}</option>
													{#each nvme.blockSubvolumes as sv}
														<option value={sv.block_device}>{sv.filesystem}/{sv.name} ({sv.block_device})</option>
													{/each}
												</select>
											</div>
											<div class="flex gap-2">
												<Button size="xs" onclick={nvmeAddNamespaceGuarded}>{i18n.t('sharing.panel.add')}</Button>
												<Button size="xs" variant="ghost" onclick={() => { nvme.addNsSubsys = ''; addNsTried = false; }}>{i18n.t('common.cancel')}</Button>
											</div>
										</div>
									{:else}
										<Button size="xs" variant="outline" class="mt-2" onclick={() => { nvme.addNsSubsys = subsys.id; }}>+ {i18n.t('sharing.nvmeof.addNamespace')}</Button>
									{/if}
								</div>

								<!-- Ports -->
								<div>
									<h4 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{i18n.t('sharing.nvmeof.portsHeading')}</h4>
									{#if subsys.ports.length === 0}
										<p class="text-xs text-muted-foreground">{i18n.t('sharing.nvmeof.notListening')}</p>
									{:else}
										<div class="flex flex-wrap gap-2">
											{#each subsys.ports as port}
												<div class="flex items-center gap-2 rounded bg-secondary/50 px-2 py-1">
													<span class="font-mono text-xs">{port.transport.toUpperCase()} {port.addr}:{port.service_id}</span>
													<Button variant="destructive" size="xs" class="h-5 text-xs" onclick={() => nvmeRemovePort(subsys.id, port.port_id)}>×</Button>
												</div>
											{/each}
										</div>
									{/if}
									{#if nvme.addPortSubsys === subsys.id}
										<div class="mt-3 rounded border p-3">
											<div class="mb-2">
												<Label class="text-xs">{i18n.t('sharing.nvmeof.transport')}</Label>
												<select bind:value={nvme.addPortTransport} class="mt-1 h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs">
													<option value="tcp">TCP</option>
													<option value="rdma" disabled={!rdma.status?.enabled}>RDMA{rdma.status?.enabled ? '' : i18n.t(rdma.status?.capable ? 'sharing.nvmeof.rdmaEnableHint' : 'sharing.nvmeof.rdmaNeedsNic')}</option>
												</select>
											</div>
											<ListenAddressPicker
												bind:address={nvme.addPortAddr}
												bind:family={nvme.addPortFamily}
												error={addPortTried ? addPortAddrError : null}
												placeholderV4="192.168.1.10"
												placeholderV6={i18n.t('sharing.panel.addrPlaceholderV6')}
											/>
											<div class="mt-2 flex items-end gap-2">
												<div>
													<Label class="text-xs">{i18n.t('sharing.panel.port')}</Label>
													<Input type="number" bind:value={nvme.addPortSvcId} class="mt-1 h-8 w-24 text-xs" />
												</div>
												<Button size="xs" onclick={nvmeAddPortGuarded}>{i18n.t('sharing.panel.add')}</Button>
												<Button size="xs" variant="ghost" onclick={() => { nvme.addPortSubsys = ''; addPortTried = false; }}>{i18n.t('common.cancel')}</Button>
											</div>
											{#if !nvme.addPortAddr && addPortTried}
												<p class="mt-1 text-[0.7rem] text-warning-foreground">{i18n.t('sharing.panel.listenAddressRequired')}</p>
											{/if}
										</div>
									{:else}
										<Button size="xs" variant="outline" class="mt-2" onclick={() => { nvme.addPortSubsys = subsys.id; }}>+ {i18n.t('sharing.nvmeof.addPort')}</Button>
									{/if}
								</div>

								<!-- Allowed Hosts -->
								<div>
									<h4 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{i18n.t('sharing.nvmeof.allowedHosts')}</h4>
									{#if subsys.allow_any_host && subsys.allowed_hosts.length === 0}
										<p class="text-xs text-muted-foreground">{i18n.t('sharing.nvmeof.anyHostHelp')}</p>
									{:else}
										<div class="space-y-1">
											{#each subsys.allowed_hosts as hostNqn}
												<div class="flex items-center gap-3 rounded bg-secondary/50 px-2 py-1.5">
													<span class="font-mono text-xs">{hostNqn}</span>
													<Button variant="destructive" size="xs" onclick={() => nvmeRemoveHost(subsys.id, hostNqn)}>{i18n.t('common.remove')}</Button>
												</div>
											{/each}
										</div>
									{/if}
									{#if nvme.addHostSubsys === subsys.id}
										<div class="mt-3 rounded border p-3">
											<div class="mb-2">
												<Label class="text-xs">{i18n.t('sharing.nvmeof.hostNqn')} {#if !nvme.addHostNqn && addHostTried}<span class="text-warning-foreground">{i18n.t('sharing.panel.required')}</span>{/if}</Label>
												<Input bind:value={nvme.addHostNqn} placeholder="nqn.2024-01.com.client:host1" class="mt-1 h-8 text-xs {requiredFieldCls(!nvme.addHostNqn, addHostTried)}" />
											</div>
											<div class="flex gap-2">
												<Button size="xs" onclick={nvmeAddHostGuarded}>{i18n.t('sharing.panel.add')}</Button>
												<Button size="xs" variant="ghost" onclick={() => { nvme.addHostSubsys = ''; addHostTried = false; }}>{i18n.t('common.cancel')}</Button>
											</div>
										</div>
									{:else}
										<Button size="xs" variant="outline" class="mt-2" onclick={() => { nvme.addHostSubsys = subsys.id; }}>+ {i18n.t('sharing.nvmeof.addHost')}</Button>
									{/if}
								</div>
							</div>
						</td>
					</tr>
				{/if}
			{/each}
		</tbody>
	</table>
{/if}
