<script lang="ts">
	/**
	 * Deploy activity strip for the app centre.
	 *
	 * Renders the engine's own job registry (`jobs.list`, kind `apps.*`) instead of
	 * a local spinner: a deploy that outlives the tab, or that failed after the
	 * operator navigated away, is only visible because the engine remembers it.
	 *
	 * Presentational on purpose — the view owns the RPC and the polling cadence
	 * (`mayPoll` + the same visibility handling as the other pollers). What this
	 * component decides is only what a row looks like.
	 *
	 * It shows running and failed/refused rows, nothing else: a strip that lists
	 * every successful deploy becomes a wall of "installed jellyfin, 3 days ago"
	 * that hides the one row someone needs. Successes are already visible as apps.
	 */
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import {
		isFailure,
		isRunning,
		shortError,
		summarize,
		type DeployJob
	} from '$lib/app-deploy-activity';
	import { uniqueKeys } from '$lib/list-keys';

	interface Props {
		jobs: DeployJob[];
		/** Opens the app's detail drawer, so the row leads somewhere. */
		onOpenApp: (name: string) => void;
	}

	let { jobs, onOpenApp }: Props = $props();

	const summary = $derived(summarize(jobs));
	// Running first (they are the reason the strip exists), then the newest
	// failures; `jobs` is already newest-first from the engine.
	const rows = $derived([...jobs].filter((job) => isRunning(job) || isFailure(job)));
	const labels = $derived(
		uniqueKeys(rows, (job) => `${job.id}:${job.state}`, 'apps.deploy.rows')
	);
</script>

{#if rows.length > 0}
	<section
		aria-label={i18n.t('apps.deploy.stripLabel')}
		class="space-y-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2"
	>
		<div class="flex flex-wrap items-center gap-2">
			<span class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
				{i18n.t('apps.deploy.stripLabel')}
			</span>
			{#if summary.running > 0}
				<Badge variant="secondary">{summary.running}</Badge>
			{/if}
		</div>
		<ul class="space-y-1">
			{#each labels as { key, item: job } (key)}
				<li class="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
					<Badge variant={isFailure(job) ? 'destructive' : 'secondary'}>
						{isFailure(job)
							? i18n.t(job.state === 'refused' ? 'apps.deploy.refused' : 'apps.deploy.failed')
							: i18n.t('apps.deploy.running')}
					</Badge>
					<span class="font-medium">{job.target}</span>
					{#if isFailure(job) && job.error}
						<span
							class="min-w-0 flex-1 truncate text-xs text-muted-foreground"
							title={job.error}>{shortError(job.error)}</span
						>
					{/if}
					<Button
						variant="ghost"
						size="sm"
						class="ml-auto"
						onclick={() => onOpenApp(job.target)}>{i18n.t('apps.deploy.open')}</Button
					>
				</li>
			{/each}
		</ul>
	</section>
{/if}
