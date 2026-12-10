<script lang="ts">
	import { untrack } from 'svelte';
	import { getClient } from '$lib/client';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import type { BackupScheduleEntry } from '$lib/types';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { ArrowRight, Check, X } from '@lucide/svelte';
	import {
		checklistVisible,
		firstRunActiveStep,
		firstRunDoneCount,
		firstRunSteps,
		hasAnyShare,
		type FirstRunFact,
		type FirstRunFacts
	} from '$lib/first-run';

	/**
	 * First-run checklist — a fixed card above the widget grid, not a widget.
	 *
	 * It is deliberately outside `<div role="group" aria-label="…grid">` so it is
	 * not draggable, not reorderable, not hidden by density, and cannot be
	 * removed from a view: the drag/keyboard model and the per-view widget
	 * preferences are untouched by onboarding.
	 *
	 * The facts it receives come from the dashboard's existing fetches
	 * (`hasFilesystem` from `fs.list`, `hasBackupSchedule` from
	 * `backup.schedule.list` when the schedule widget is on screen). The one
	 * thing the dashboard does not fetch is a share inventory, so this component
	 * probes it once per mount — and only on a box where a filesystem exists,
	 * because without one the other two steps cannot be further along. That is a
	 * single bounded set of calls, not a poll.
	 */

	let {
		hasFilesystem,
		hasBackupSchedule = null,
		scheduleWidgetVisible = false,
		dismissed = false,
		onDismiss
	}: {
		hasFilesystem: FirstRunFact;
		hasBackupSchedule?: FirstRunFact;
		/** Whether the dashboard already fetches `backup.schedule.list` itself. */
		scheduleWidgetVisible?: boolean;
		dismissed?: boolean;
		onDismiss: () => void;
	} = $props();

	const SHARE_LIST_METHODS = ['share.nfs.list', 'share.smb.list', 'share.iscsi.list', 'share.nvmeof.list'] as const;

	let observedShares = $state<FirstRunFact>(null);
	let observedSchedule = $state<FirstRunFact>(null);
	// Plain (non-reactive) guard: it must not re-trigger the effect it sits in.
	let probeStarted = false;

	async function probeMissingFacts(probeSchedule: boolean) {
		const client = getClient();
		const [shareLists, scheduleEntries] = await Promise.all([
			Promise.allSettled(SHARE_LIST_METHODS.map((method) => client.call<unknown[]>(method))),
			probeSchedule
				? client
						.call<BackupScheduleEntry[]>('backup.schedule.list')
						.then((entries) => entries.length > 0)
						.catch(() => null)
				: Promise.resolve(null)
		]);
		observedShares = hasAnyShare(
			shareLists.map((result) => (result.status === 'fulfilled' ? (result.value?.length ?? 0) : null))
		);
		if (scheduleEntries !== null && scheduleEntries !== undefined) observedSchedule = scheduleEntries;
	}

	// Effects never run during SSR, so the server render is pure markup with the
	// props it was given — which is what the SSR test asserts.
	$effect(() => {
		// No probe for a dismissed card: nothing would be shown with the answer.
		if (dismissed || hasFilesystem !== true || probeStarted) return;
		probeStarted = true;
		void probeMissingFacts(!scheduleWidgetVisible && untrack(() => hasBackupSchedule) === null);
	});

	let facts = $derived<FirstRunFacts>({
		hasFilesystem,
		hasShare: observedShares,
		hasBackupSchedule: hasBackupSchedule ?? observedSchedule
	});
	let steps = $derived(firstRunSteps(facts));
	let doneCount = $derived(firstRunDoneCount(steps));
	let activeStep = $derived(firstRunActiveStep(steps));
	let visible = $derived(checklistVisible(steps, dismissed));
</script>

{#if visible}
	<Card class="mb-4 border-primary/30 bg-primary/5" aria-labelledby="first-run-checklist-title">
		<CardContent class="py-4">
			<div class="flex flex-wrap items-start justify-between gap-3">
				<div class="min-w-0">
					<h2 id="first-run-checklist-title" class="text-base font-bold">{i18n.t('onboarding.checklist.title')}</h2>
					<p class="mt-0.5 max-w-2xl text-sm text-muted-foreground">{i18n.t('onboarding.checklist.body')}</p>
				</div>
				<div class="flex items-center gap-2">
					<span class="text-xs text-muted-foreground">{i18n.t('onboarding.checklist.progress', { done: doneCount, count: steps.length })}</span>
					<Button variant="ghost" size="icon-sm" onclick={onDismiss} aria-label={i18n.t('onboarding.checklist.dismiss')} title={i18n.t('onboarding.checklist.dismiss')}>
						<X />
					</Button>
				</div>
			</div>

			<ol class="mt-3 list-none space-y-2">
				{#each steps as step, index (step.id)}
					{@const isActive = activeStep?.id === step.id}
					<li class="flex flex-wrap items-start gap-3 rounded-md border px-3 py-2 {isActive ? 'border-primary/40 bg-background/80' : 'border-border/60 bg-background/40'}">
						<span
							class="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-xs font-semibold {step.done ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground'}"
							aria-hidden="true"
						>
							{#if step.done}<Check class="h-3.5 w-3.5" />{:else}{index + 1}{/if}
						</span>
						<div class="min-w-0 flex-1">
							<div class="flex flex-wrap items-center gap-2">
								<span class="text-sm font-medium {step.done ? 'text-muted-foreground' : ''}">{i18n.t(`onboarding.step.${step.id}.title`)}</span>
								<span class="text-xs text-muted-foreground">{step.done ? i18n.t('onboarding.step.done') : i18n.t('onboarding.step.todo')}</span>
							</div>
							<p class="mt-0.5 text-xs text-muted-foreground">{i18n.t(`onboarding.step.${step.id}.why`)}</p>
						</div>
						{#if !step.done}
							<a href={step.href} class="inline-flex items-center gap-1 self-center text-xs font-medium text-primary underline-offset-4 hover:underline">
								{i18n.t(`onboarding.step.${step.id}.action`)}
								<ArrowRight class="h-3.5 w-3.5" aria-hidden="true" />
							</a>
						{/if}
					</li>
				{/each}
			</ol>
		</CardContent>
	</Card>
{/if}
