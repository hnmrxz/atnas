<script lang="ts">
	import type { DashboardDensity } from '$lib/dashboard.svelte';
	import type {
		DashboardHealthFreshness,
		ManagedContainerHealthSummary,
		ServiceHealthSummary,
	} from '$lib/dashboard-health';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Card, CardContent } from '$lib/components/ui/card';

	let {
		kind,
		services = null,
		containers = null,
		freshness,
		density,
	}: {
		kind: 'services' | 'containers';
		services?: ServiceHealthSummary | null;
		containers?: ManagedContainerHealthSummary | null;
		freshness: DashboardHealthFreshness;
		density: DashboardDensity;
	} = $props();

	type TilePresentation = {
		label: string;
		detail: string;
		tone: 'healthy' | 'warning' | 'neutral';
	};

	function stalePresentation(previous: TilePresentation): TilePresentation {
		// English reads "Stale - healthy", so the embedded label is lowercased;
		// Chinese has no case, so this is a no-op there.
		const label = previous.label.toLowerCase();
		return {
			label: i18n.t('dashboard.health.stale', { label }),
			detail: i18n.t('dashboard.health.staleDetail', { label }),
			tone: 'warning',
		};
	}

	function refreshingPresentation(previous: TilePresentation): TilePresentation {
		const label = previous.label.toLowerCase();
		return {
			label: i18n.t('dashboard.health.refreshing', { label }),
			detail: i18n.t('dashboard.health.refreshingDetail', { label }),
			tone: 'neutral',
		};
	}

	function servicePresentation(): TilePresentation {
		if (freshness === 'loading') return { label: i18n.t('dashboard.health.loading'), detail: i18n.t('dashboard.health.checkingServices'), tone: 'neutral' };
		if (!services || freshness === 'unavailable') return { label: i18n.t('dashboard.health.unavailable'), detail: i18n.t('dashboard.health.serviceHealthUnavailable'), tone: 'neutral' };
		const missing = services.enabled - services.running;
		const current: TilePresentation = services.enabled === 0
			? { label: i18n.t('dashboard.health.noServices'), detail: i18n.t('dashboard.health.noServicesExpected'), tone: 'neutral' }
			: services.running === services.enabled
				? { label: i18n.t('dashboard.health.healthy'), detail: i18n.t('dashboard.health.allServicesRunning'), tone: 'healthy' }
				: {
					label: i18n.t('dashboard.health.unhealthy'),
					detail: missing === 1
						? i18n.t('dashboard.health.servicesNotRunningOne')
						: i18n.t('dashboard.health.servicesNotRunningMany', { count: missing }),
					tone: 'warning',
				};
		if (freshness === 'refreshing') return refreshingPresentation(current);
		return freshness === 'stale' ? stalePresentation(current) : current;
	}

	function containerPresentation(): TilePresentation {
		if (freshness === 'loading') return { label: i18n.t('dashboard.health.loading'), detail: i18n.t('dashboard.health.checkingContainers'), tone: 'neutral' };
		if (!containers || freshness === 'unavailable') return { label: i18n.t('dashboard.health.unavailable'), detail: i18n.t('dashboard.health.containerHealthUnavailable'), tone: 'neutral' };
		let current: TilePresentation;
		if (containers.runtime === 'disabled') {
			current = { label: i18n.t('dashboard.health.disabled'), detail: i18n.t('dashboard.health.dockerDisabled'), tone: 'neutral' };
		} else if (containers.runtime === 'down') {
			current = {
				label: i18n.t('dashboard.health.unhealthy'),
				detail: i18n.t('dashboard.health.dockerDown') + (containers.expected == null ? i18n.t('dashboard.health.expectedUnavailable') : ''),
				tone: 'warning',
			};
		} else if (containers.expected == null || containers.running == null) {
			current = { label: i18n.t('dashboard.health.unavailable'), detail: i18n.t('dashboard.health.containerInventoryUnavailable'), tone: 'neutral' };
		} else if (containers.expected === 0) {
			current = { label: i18n.t('dashboard.health.healthy'), detail: i18n.t('dashboard.health.noContainers'), tone: 'healthy' };
		} else if (containers.running === containers.expected) {
			current = { label: i18n.t('dashboard.health.healthy'), detail: i18n.t('dashboard.health.allContainersRunning'), tone: 'healthy' };
		} else {
			const stopped = containers.expected - containers.running;
			current = {
				label: i18n.t('dashboard.health.unhealthy'),
				detail: stopped === 1
					? i18n.t('dashboard.health.containersNotRunningOne')
					: i18n.t('dashboard.health.containersNotRunningMany', { count: stopped }),
				tone: 'warning',
			};
		}
		if (freshness === 'refreshing') return refreshingPresentation(current);
		return freshness === 'stale' ? stalePresentation(current) : current;
	}

	function tileClass(tone: TilePresentation['tone']): string {
		if (tone === 'healthy') return 'border-emerald-500/30 bg-emerald-500/5';
		if (tone === 'warning') return 'border-amber-500/40 bg-amber-500/5';
		return 'border-border';
	}

	function labelClass(tone: TilePresentation['tone']): string {
		if (tone === 'healthy') return 'text-success-foreground';
		if (tone === 'warning') return 'text-warning-foreground';
		return 'text-muted-foreground';
	}

	let state = $derived(kind === 'services' ? servicePresentation() : containerPresentation());
</script>

<Card class="h-full overflow-hidden {tileClass(state.tone)}">
	{#if kind === 'services'}
		<a href="/services" class="block h-full rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background" aria-label={i18n.t('dashboard.health.servicesAria', { label: state.label, detail: services ? i18n.t('dashboard.health.servicesCounts', { enabled: services.enabled, running: services.running }) : state.detail })}>
			<CardContent class={density === 'compact' ? 'px-4 py-3' : 'px-5 py-4'}>
				<div class="flex items-center justify-between gap-3">
					<div class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{i18n.t('dashboard.health.services')}</div>
					<div class="text-xs font-semibold {labelClass(state.tone)}">{state.label}</div>
				</div>
				{#if services}
					<div class="mt-2 text-xl font-bold tabular-nums">{i18n.t('dashboard.health.enabledRunning', { enabled: services.enabled, running: services.running })}</div>
				{:else}
					<div class="mt-2 text-xl font-bold text-muted-foreground">{state.label}</div>
				{/if}
				<div class="mt-1 text-xs text-muted-foreground" role={freshness === 'refreshing' || freshness === 'stale' || freshness === 'unavailable' ? 'status' : undefined}>{state.detail}</div>
			</CardContent>
		</a>
	{:else}
		<a href="/apps" class="block h-full rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background" aria-label={i18n.t('dashboard.health.containersAria', { label: state.label, detail: containers?.expected != null && containers.running != null ? i18n.t('dashboard.health.containerCounts', { expected: containers.expected, running: containers.running }) : state.detail })}>
			<CardContent class={density === 'compact' ? 'px-4 py-3' : 'px-5 py-4'}>
				<div class="flex items-center justify-between gap-3">
					<div class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{i18n.t('dashboard.health.containers')}</div>
					<div class="text-xs font-semibold {labelClass(state.tone)}">{state.label}</div>
				</div>
				{#if containers?.expected != null && containers.running != null}
					<div class="mt-2 text-xl font-bold tabular-nums">{i18n.t('dashboard.health.expectedRunning', { expected: containers.expected, running: containers.running })}</div>
				{:else}
					<div class="mt-2 text-xl font-bold text-muted-foreground">{state.label}</div>
				{/if}
				<div class="mt-1 text-xs text-muted-foreground" role={freshness === 'refreshing' || freshness === 'stale' || freshness === 'unavailable' ? 'status' : undefined}>{state.detail}</div>
			</CardContent>
		</a>
	{/if}
</Card>
