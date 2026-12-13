<script lang="ts">
	import type { ActiveOperation } from '$lib/types';
	import type { DashboardDensity, DashboardWidgetPresentation } from '$lib/dashboard.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { formatFixed } from '$lib/format';
	import { Card, CardContent, CardHeader, CardTitle } from '$lib/components/ui/card';
	import { Activity, CheckCircle2, TriangleAlert } from '@lucide/svelte';

	let { operations, loaded, density, presentation }: { operations: ActiveOperation[]; loaded: boolean; density: DashboardDensity; presentation: DashboardWidgetPresentation } = $props();

	// The operation kinds are shared with the Operations page, so their labels
	// come from the storage fragment rather than being duplicated here.
	const KIND_KEYS: Record<string, string> = {
		scrub: 'operations.kindScrub',
		evacuate: 'operations.kindEvacuate',
		reconcile: 'operations.kindReconcile',
		copygc: 'operations.kindCopygc',
		copy: 'operations.kindCopy',
	};

	function kindLabel(kind: string): string {
		const key = KIND_KEYS[kind];
		return key ? i18n.t(key) : kind;
	}
</script>

{#if presentation === 'tiny'}
	<Card>
		<CardContent class="flex min-h-10 items-center gap-2 px-3 py-2 text-xs" aria-live="polite">
			{#if !loaded}
				<TriangleAlert class="h-4 w-4 shrink-0 text-muted-foreground" />
				<span class="font-medium text-muted-foreground">{i18n.t('dashboard.operations.unavailable')}</span>
			{:else if operations.length === 0}
				<CheckCircle2 class="h-4 w-4 shrink-0 text-success-foreground" />
				<span class="font-medium">{i18n.t('dashboard.operations.none')}</span>
			{:else}
				<Activity class="h-4 w-4 shrink-0 text-warning-foreground" />
				<span class="min-w-0 truncate font-medium text-warning-foreground" title={operations[0].detail}>{i18n.t('dashboard.operations.active', { count: operations.length, kind: kindLabel(operations[0].kind), fs: operations[0].fs })}</span>
				<a href="/operations" class="ml-auto shrink-0 text-primary hover:underline">{i18n.t('dashboard.operations.open')}</a>
			{/if}
		</CardContent>
	</Card>
{:else}
	<Card>
		<CardHeader class={density === 'compact' ? 'px-4 py-2.5' : 'pb-2'}>
			<CardTitle class="flex items-center justify-between gap-3 text-xs uppercase tracking-wide text-muted-foreground">
				<span class="flex items-center gap-2">{#if !loaded}<TriangleAlert class="h-4 w-4 text-muted-foreground" />{:else if operations.length > 0}<Activity class="h-4 w-4 text-warning-foreground" />{:else}<CheckCircle2 class="h-4 w-4 text-success-foreground" />{/if} {i18n.t('dashboard.widget.operations')}</span>
				<a href="/operations" class="normal-case tracking-normal text-primary hover:underline">{i18n.t('dashboard.operations.open')}</a>
			</CardTitle>
		</CardHeader>
		<CardContent class={density === 'compact' ? 'px-4 pb-3' : ''}>
			{#if !loaded}
				<p class="text-sm text-muted-foreground">{i18n.t('dashboard.operations.unavailableSentence')}</p>
			{:else if operations.length === 0}
				<p class="text-sm text-muted-foreground">{i18n.t('dashboard.operations.idle')}</p>
			{:else}
				<div class="grid gap-2 md:grid-cols-2">
					{#each operations as operation}
						<div class="rounded-md border border-border px-3 py-2">
							<div class="flex items-center gap-2"><span class="text-sm font-semibold">{kindLabel(operation.kind)}</span><span class="font-mono text-xs text-muted-foreground">{operation.fs}</span>{#if operation.progress_percent != null}<span class="ml-auto text-xs tabular-nums text-warning-foreground">{formatFixed(operation.progress_percent, 0)}%</span>{/if}</div>
							<p class="mt-1 truncate text-xs text-muted-foreground" title={operation.detail}>{operation.detail}</p>
							{#if operation.progress_percent != null}<div class="mt-2 h-1.5 overflow-hidden rounded bg-muted"><div class="h-full bg-amber-500" style="width: {Math.max(0, Math.min(100, operation.progress_percent))}%"></div></div>{/if}
						</div>
					{/each}
				</div>
			{/if}
		</CardContent>
	</Card>
{/if}
