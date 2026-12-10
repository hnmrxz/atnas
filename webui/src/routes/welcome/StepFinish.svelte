<script lang="ts">
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import {
		setupSkippedSteps,
		type FirstRunStep,
		type SetupStep,
		type SetupStepId
	} from '$lib/first-run';

	/**
	 * Step 6 — the summary.
	 *
	 * "What is set" comes from the wizard steps' own predicates; "Still to do"
	 * comes from `firstRunSteps`, i.e. the dashboard checklist's definition, so
	 * the two surfaces cannot disagree about what remains. Nothing here decides
	 * completion: the page's Finish button persists that server-side.
	 */
	let {
		steps = [],
		checklist = [],
		skipped = [],
		supported = true
	}: {
		steps?: SetupStep[];
		checklist?: FirstRunStep[];
		skipped?: SetupStepId[];
		supported?: boolean;
	} = $props();

	let doneSteps = $derived(steps.filter((step) => step.id !== 'finish' && step.done));
	let skippedSteps = $derived(setupSkippedSteps(steps, skipped));
	let gaps = $derived(checklist.filter((step) => !step.done));
</script>

<div class="space-y-5">
	<p class="text-sm text-muted-foreground">{i18n.t('welcome.step.finish.body')}</p>

	{#if !supported}
		<p class="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground" role="status">
			{i18n.t('welcome.unsupported')}
		</p>
	{/if}

	<section>
		<h3 class="text-sm font-medium">{i18n.t('welcome.step.finish.setHeading')}</h3>
		{#if doneSteps.length === 0}
			<p class="mt-1 text-sm text-muted-foreground">{i18n.t('welcome.step.finish.setNone')}</p>
		{:else}
			<ul class="mt-2 flex flex-wrap gap-2">
				{#each doneSteps as step (step.id)}
					<li class="flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-xs">
						{i18n.t(`welcome.step.${step.id}.title`)}
						<Badge variant="secondary">{i18n.t('welcome.done')}</Badge>
					</li>
				{/each}
			</ul>
		{/if}
	</section>

	<section>
		<h3 class="text-sm font-medium">{i18n.t('welcome.step.finish.skippedHeading')}</h3>
		{#if skippedSteps.length === 0}
			<p class="mt-1 text-sm text-muted-foreground">{i18n.t('welcome.step.finish.skippedNone')}</p>
		{:else}
			<ul class="mt-2 flex flex-wrap gap-2">
				{#each skippedSteps as step (step.id)}
					<li class="flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-xs">
						{i18n.t(`welcome.step.${step.id}.title`)}
						<Badge variant="outline">{i18n.t('welcome.skipped')}</Badge>
					</li>
				{/each}
			</ul>
		{/if}
	</section>

	<section>
		<h3 class="text-sm font-medium">{i18n.t('welcome.step.finish.gapsHeading')}</h3>
		{#if gaps.length === 0}
			<p class="mt-1 text-sm text-muted-foreground">{i18n.t('welcome.step.finish.gapsNone')}</p>
		{:else}
			<ul class="mt-2 space-y-1.5">
				{#each gaps as gap (gap.id)}
					<li class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm">
						<span>
							{i18n.t(`onboarding.step.${gap.id}.title`)}
							<span class="ml-1 text-xs text-muted-foreground">
								{gap.known ? i18n.t('welcome.notDone') : ''}
							</span>
						</span>
						<a href={gap.href} class="text-xs font-medium text-primary underline-offset-4 hover:underline">
							{i18n.t(`onboarding.step.${gap.id}.action`)}
						</a>
					</li>
				{/each}
			</ul>
		{/if}
	</section>

	<section class="rounded-md border border-border bg-muted/30 p-4">
		<h3 class="text-sm font-medium">{i18n.t('welcome.step.finish.appsTitle')}</h3>
		<p class="mt-1 text-sm text-muted-foreground">{i18n.t('welcome.step.finish.appsBody')}</p>
		<Button class="mt-3" href="/apps">{i18n.t('welcome.step.finish.openApps')}</Button>
	</section>

	<p class="text-xs text-muted-foreground">{i18n.t('welcome.step.finish.finishHint')}</p>
</div>
