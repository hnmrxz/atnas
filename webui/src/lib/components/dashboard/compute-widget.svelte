<script lang="ts">
	import type { DashboardDensity } from '$lib/dashboard.svelte';
	import type { DashboardHealthFreshness, ManagedContainerHealthSummary } from '$lib/dashboard-health';
	import type { AppsStatus, VmStatus } from '$lib/types';
	import { formatBytes } from '$lib/format';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Card, CardContent } from '$lib/components/ui/card';

	let {
		vms = null,
		vmFreshness,
		appsStatus = null,
		containers = null,
		containerFreshness,
		density,
	}: {
		vms?: VmStatus[] | null;
		vmFreshness: DashboardHealthFreshness;
		appsStatus?: AppsStatus | null;
		containers?: ManagedContainerHealthSummary | null;
		containerFreshness: DashboardHealthFreshness;
		density: DashboardDensity;
	} = $props();

	let runningVms = $derived(vms?.filter((vm) => vm.running) ?? []);
	let activeVcpus = $derived(runningVms.reduce((total, vm) => total + vm.cpus, 0));
	let activeMemory = $derived(runningVms.reduce((total, vm) => total + vm.memory_mib, 0) * 1024 * 1024);

	function freshnessLabel(freshness: DashboardHealthFreshness): string | null {
		if (freshness === 'loading') return i18n.t('dashboard.compute.freshness.loading');
		if (freshness === 'refreshing') return i18n.t('dashboard.compute.freshness.refreshing');
		if (freshness === 'stale') return i18n.t('dashboard.compute.freshness.stale');
		if (freshness === 'unavailable') return i18n.t('dashboard.compute.freshness.unavailable');
		return null;
	}

	function freshnessClass(freshness: DashboardHealthFreshness): string {
		return freshness === 'stale' ? 'text-warning-foreground' : 'text-muted-foreground';
	}

	function freshnessDescription(freshness: DashboardHealthFreshness): string {
		if (freshness === 'current') return '';
		// The English sentence embeds the state mid-sentence ("Data stale."), so
		// the label is lowercased; Chinese has no case, so this is a no-op there.
		const state = (freshnessLabel(freshness) ?? '').toLowerCase();
		return i18n.t('dashboard.compute.dataSuffix', { state });
	}

	function vmAriaLabel(): string {
		if (!vms) return vmFreshness === 'loading'
			? i18n.t('dashboard.compute.vmLoadingAria')
			: i18n.t('dashboard.compute.vmUnavailableAria');
		return i18n.t('dashboard.compute.vmAria', {
			running: runningVms.length,
			total: vms.length,
			vcpus: activeVcpus,
			memory: formatBytes(activeMemory),
			freshness: freshnessDescription(vmFreshness),
		});
	}

	function dockerLabel(): string {
		if (!appsStatus) return containerFreshness === 'loading'
			? i18n.t('dashboard.compute.freshness.loading')
			: i18n.t('dashboard.compute.freshness.unavailable');
		if (!appsStatus.enabled) return i18n.t('dashboard.compute.dockerDisabled');
		if (!appsStatus.running) return i18n.t('dashboard.compute.dockerDown');
		if (containers?.expected == null || containers.running == null) return i18n.t('dashboard.compute.dockerInventoryUnavailable');
		return `${containers.running} / ${containers.expected}`;
	}

	function dockerDetail(): string {
		if (!appsStatus) return containerFreshness === 'loading'
			? i18n.t('dashboard.compute.dockerChecking')
			: i18n.t('dashboard.compute.dockerStatusUnavailable');
		if (!appsStatus.enabled) return i18n.t('dashboard.compute.dockerDisabledDetail');
		if (!appsStatus.running) return i18n.t('dashboard.compute.dockerNotRunning');
		if (containers?.expected == null || containers.running == null) {
			return appsStatus.app_count === 1
				? i18n.t('dashboard.compute.appsConfiguredOne')
				: i18n.t('dashboard.compute.appsConfiguredMany', { count: appsStatus.app_count });
		}
		return appsStatus.app_count === 1
			? i18n.t('dashboard.compute.appsRunningOne')
			: i18n.t('dashboard.compute.appsRunningMany', { count: appsStatus.app_count });
	}

	function dockerClass(): string {
		if (containerFreshness === 'stale') return 'text-warning-foreground';
		if (!appsStatus || !appsStatus.enabled) return 'text-muted-foreground';
		if (!appsStatus.running) return 'text-warning-foreground';
		if (containers?.expected != null && containers.running === containers.expected) return 'text-success-foreground';
		return 'text-warning-foreground';
	}
</script>

<Card class="h-full overflow-hidden">
	<CardContent class="p-0">
		<div class="grid grid-cols-2 divide-x divide-border">
			<a href="/vms" class="min-w-0 {density === 'compact' ? 'p-3' : 'p-4'} outline-none transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" aria-label={vmAriaLabel()}>
				<div class="flex min-w-0 items-center justify-between gap-2">
					<div class="truncate text-xs font-medium uppercase tracking-wide text-muted-foreground">{i18n.t('dashboard.compute.vms')}</div>
					{#if freshnessLabel(vmFreshness)}<div class="shrink-0 text-[0.68rem] font-semibold {freshnessClass(vmFreshness)}" role={vmFreshness === 'refreshing' || vmFreshness === 'stale' || vmFreshness === 'unavailable' ? 'status' : undefined}>{freshnessLabel(vmFreshness)}</div>{/if}
				</div>
				{#if vms}
					<div class="mt-2 text-2xl font-bold tabular-nums">{runningVms.length} <span class="text-base font-medium text-muted-foreground">/ {vms.length}</span></div>
					<div class="text-xs text-muted-foreground">{i18n.t('dashboard.compute.running')}</div>
					<div class="mt-2 truncate text-xs text-muted-foreground" title={i18n.t('dashboard.compute.vmAllocationTitle', { vcpus: activeVcpus, memory: formatBytes(activeMemory) })}>{runningVms.length > 0 ? i18n.t('dashboard.compute.vmAllocation', { vcpus: activeVcpus, memory: formatBytes(activeMemory) }) : vms.length > 0 ? i18n.t('dashboard.compute.vmNoAllocation') : i18n.t('dashboard.compute.vmNone')}</div>
				{:else}
					<div class="mt-2 text-lg font-bold text-muted-foreground">{vmFreshness === 'loading' ? i18n.t('dashboard.compute.freshness.loading') : i18n.t('dashboard.compute.freshness.unavailable')}</div>
					<div class="mt-2 text-xs text-muted-foreground">{vmFreshness === 'loading' ? i18n.t('dashboard.compute.vmLoading') : i18n.t('dashboard.compute.vmUnavailable')}</div>
				{/if}
			</a>

			<a href="/apps" class="min-w-0 {density === 'compact' ? 'p-3' : 'p-4'} outline-none transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" aria-label={i18n.t('dashboard.compute.dockerAria', { label: dockerLabel(), detail: `${dockerDetail()}${freshnessDescription(containerFreshness)}` })}>
				<div class="flex min-w-0 items-center justify-between gap-2">
					<div class="truncate text-xs font-medium uppercase tracking-wide text-muted-foreground">{i18n.t('dashboard.compute.docker')}</div>
					{#if freshnessLabel(containerFreshness)}<div class="shrink-0 text-[0.68rem] font-semibold {freshnessClass(containerFreshness)}" role={containerFreshness === 'refreshing' || containerFreshness === 'stale' || containerFreshness === 'unavailable' ? 'status' : undefined}>{freshnessLabel(containerFreshness)}</div>{/if}
				</div>
				<div class="mt-2 truncate text-2xl font-bold tabular-nums {dockerClass()}" title={dockerLabel()}>{dockerLabel()}</div>
				<div class="mt-2 text-xs text-muted-foreground">{dockerDetail()}</div>
			</a>
		</div>
	</CardContent>
</Card>
