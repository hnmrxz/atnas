<script lang="ts">
	import type { DashboardDensity, DashboardWidgetPresentation } from '$lib/dashboard.svelte';
	import type { ActiveAlert } from '$lib/types';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Card, CardContent, CardHeader, CardTitle } from '$lib/components/ui/card';
	import { CheckCircle2, TriangleAlert } from '@lucide/svelte';

	let { alerts, loaded, density, presentation }: { alerts: ActiveAlert[]; loaded: boolean; density: DashboardDensity; presentation: DashboardWidgetPresentation } = $props();
	let criticalCount = $derived(alerts.filter((alert) => alert.severity === 'critical').length);

	function alertCountLabel(): string {
		return alerts.length === 1
			? i18n.t('dashboard.alerts.countOne')
			: i18n.t('dashboard.alerts.countMany', { count: alerts.length });
	}
</script>

{#if presentation === 'tiny'}
	<Card aria-live="polite" class={criticalCount > 0 ? 'border-destructive/80' : ''}>
		<CardContent class="flex min-h-10 items-center gap-2 px-3 py-2 text-xs">
			{#if !loaded}
				<TriangleAlert class="h-4 w-4 shrink-0 text-muted-foreground" />
				<span class="font-medium text-muted-foreground">{i18n.t('dashboard.alerts.unavailable')}</span>
			{:else if alerts.length === 0}
				<CheckCircle2 class="h-4 w-4 shrink-0 text-success-foreground" />
				<span class="font-medium">{i18n.t('dashboard.alerts.none')}</span>
			{:else}
				<TriangleAlert class="h-4 w-4 shrink-0 {criticalCount > 0 ? 'text-destructive-foreground' : 'text-warning-foreground'}" />
				<span class="font-medium {criticalCount > 0 ? 'text-destructive-foreground' : 'text-warning-foreground'}">{alertCountLabel()}{criticalCount > 0 ? i18n.t('dashboard.alerts.critical', { count: criticalCount }) : ''}</span>
				<a href="/alerts" class="ml-auto shrink-0 text-primary hover:underline">{i18n.t('dashboard.alerts.open')}</a>
			{/if}
		</CardContent>
	</Card>
{:else}
	<Card aria-live="polite" class={criticalCount > 0 ? 'border-destructive/80' : ''}>
		<CardHeader class={density === 'compact' ? 'px-4 py-2.5' : 'pb-2'}>
			<CardTitle class="flex items-center gap-2 text-xs uppercase tracking-wide text-muted-foreground">
				{#if !loaded}
					<TriangleAlert class="h-4 w-4 text-muted-foreground" /> {i18n.t('dashboard.alerts.unavailable')}
				{:else if alerts.length === 0}
					<CheckCircle2 class="h-4 w-4 text-success-foreground" /> {i18n.t('dashboard.alerts.none')}
				{:else}
					<TriangleAlert class="h-4 w-4 text-warning-foreground" /> {alertCountLabel()}
				{/if}
			</CardTitle>
		</CardHeader>
		{#if loaded && alerts.length > 0}
			<CardContent class={density === 'compact' ? 'px-4 pb-3' : ''}>
				<div class="space-y-2">
					{#each alerts as alert}
						<div class="flex items-start gap-3 rounded-md border px-3 py-2 text-sm {alert.severity === 'critical' ? 'border-destructive/15 bg-destructive/70 text-destructive-foreground' : 'border-warning/15 bg-warning/60 text-warning-foreground'}">
							<span class="mt-1 h-2 w-2 shrink-0 rounded-full {alert.severity === 'critical' ? 'bg-red-400' : 'bg-amber-400'}"></span>
							<span class="text-[0.65rem] font-bold uppercase tracking-wide">{alert.severity}</span>
							<span class="min-w-0 flex-1">{alert.message}</span>
						</div>
					{/each}
				</div>
			</CardContent>
		{/if}
	</Card>
{/if}
