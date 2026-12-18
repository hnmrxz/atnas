<script lang="ts">
	/**
	 * BackupJobsBoard (v3.4 R176-work) — the engine job board of BackupsView:
	 * one card per job in backup.jobs.list, several jobs at once, each with its
	 * own progress. The hint states the invariant: this surface may close at any
	 * time and the engine keeps working.
	 *
	 * Presentational only: BackupsView remains the single owner of engineJobs,
	 * polling (jobPoll/statePoll), profiles/snapshots/activeJobs, retryFailure()
	 * and every RPC. The pure helpers are passed in as props.
	 */
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { i18n } from '$lib/i18n/i18n.svelte';

	let {
		jobs,
		profileName,
		profileFor,
		jobPercent,
		isActiveJob,
		jobStateLabelKey,
		jobKindLabelKey,
		nextRunFor,
		verificationFor,
		verificationBadge,
		diagnoseFailure,
		jobRetryKind,
		formatRunTimestamp,
		formatScheduleTimestamp,
		onretry
	}: {
		jobs: any[];
		profileName: (profileId: string) => string;
		profileFor: (profileId: string) => any;
		jobPercent: (job: any) => number | null;
		isActiveJob: (job: any) => boolean;
		jobStateLabelKey: (state: any) => string;
		jobKindLabelKey: (kind: any) => string | null;
		nextRunFor: (profileId: string) => any;
		verificationFor: (profile: any) => any;
		verificationBadge: (state: any) => any;
		diagnoseFailure: (error: any) => any;
		jobRetryKind: (kind: any) => any;
		formatRunTimestamp: (timestamp: string) => string;
		formatScheduleTimestamp: (nextRun: any) => string;
		onretry: (profileId: string, kind: any) => void;
	} = $props();
</script>

<!--
The engine job board. One card per job in `backup.jobs.list` — several
jobs at once, each with its own progress — not one badge per profile.
The hint states the invariant the panel relies on: this surface may
close at any time and the engine keeps working.
-->
<section class="space-y-2" aria-labelledby="bk-jobs-heading">
	<div class="min-w-0">
		<h2 id="bk-jobs-heading" class="text-[0.9375rem] font-semibold tracking-tight">{i18n.t('backups.jobsTitle')}</h2>
		<p class="meta">{i18n.t('backups.jobsHint')}</p>
	</div>
	{#if jobs.length === 0}
		<p class="text-sm text-muted-foreground">{i18n.t('backups.jobsEmpty')}</p>
	{:else}
		<ul class="grid gap-3 md:grid-cols-2">
			{#each jobs as job (job.id)}
				{@const percent = jobPercent(job)}
				{@const jobProfile = profileFor(job.profile_id)}
				{@const verdict = jobProfile ? verificationFor(jobProfile) : null}
				{@const failure = job.state === 'failed' ? diagnoseFailure(job.error) : null}
				{@const retry = job.state === 'failed' ? jobRetryKind(job.kind) : null}
				{@const nextRun = nextRunFor(job.profile_id)}
				<li>
					<Card>
						<CardContent class="space-y-2 pt-4 pb-4">
							<div class="flex flex-wrap items-center gap-2">
								<span class="font-semibold">{profileName(job.profile_id)}</span>
								<Badge variant={job.state === 'failed' ? 'destructive' : job.state === 'succeeded' ? 'secondary' : 'outline'}>
									{i18n.t(jobStateLabelKey(job.state))}
								</Badge>
								<span class="text-xs text-muted-foreground">{i18n.t(jobKindLabelKey(job.kind) ?? job.kind)}</span>
							</div>
							{#if isActiveJob(job)}
								{#if percent !== null}
									<div class="flex items-center gap-2">
										<div class="bg-muted h-1.5 flex-1 overflow-hidden rounded" aria-hidden="true">
											<div class="bg-primary h-full" style="width: {percent}%"></div>
										</div>
										<span class="text-xs text-muted-foreground">{i18n.t('backups.jobPercent', { percent })}</span>
									</div>
								{:else}
									<p class="text-xs text-muted-foreground">{i18n.t('backups.jobWorking')}</p>
								{/if}
								{#if job.progress}
									<pre class="max-h-24 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-2 font-mono text-xs text-muted-foreground">{job.progress}</pre>
								{/if}
							{/if}
							<div class="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
								{#if job.started_at}<span>{i18n.t('backups.jobStarted', { time: formatRunTimestamp(job.started_at) })}</span>{/if}
								{#if job.finished_at}<span>{i18n.t('backups.jobFinished', { time: formatRunTimestamp(job.finished_at) })}</span>{/if}
								{#if nextRun}<span>{i18n.t('backups.jobNextRun', { time: formatScheduleTimestamp(nextRun) })}</span>{/if}
							</div>
							{#if verdict}
								{@const jobVerdictBadge = verificationBadge(verdict.state)}
								{#if jobVerdictBadge}
									<div class="flex flex-wrap items-center gap-2 text-xs">
										<Badge variant={jobVerdictBadge.variant} class={jobVerdictBadge.className} title={verdict.summary}>
											{i18n.t(jobVerdictBadge.labelKey)}
										</Badge>
										<span class="text-muted-foreground">{i18n.t('backups.lastVerified', { time: formatRunTimestamp(verdict.verified_at) })}</span>
									</div>
								{/if}
							{/if}
							{#if failure}
								<div class="space-y-1 rounded-md border border-destructive/40 bg-destructive/10 p-2">
									<div class="text-xs font-semibold text-destructive-foreground">{i18n.t('backups.failureTitle')}</div>
									<p class="text-xs text-muted-foreground">{i18n.t(failure.hintKey)}</p>
									<pre class="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-xs">{failure.raw}</pre>
									{#if retry}
										<Button size="xs" variant="outline" onclick={() => onretry(job.profile_id, retry)}>{i18n.t('backups.retry')}</Button>
									{/if}
								</div>
							{/if}
						</CardContent>
					</Card>
				</li>
			{/each}
		</ul>
	{/if}
</section>
