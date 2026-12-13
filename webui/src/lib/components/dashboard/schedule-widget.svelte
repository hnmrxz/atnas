<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import type { DashboardDensity } from '$lib/dashboard.svelte';
	import type { DashboardHealthFreshness } from '$lib/dashboard-health';
	import type { BackupScheduleEntry } from '$lib/types';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { formatComponents } from '$lib/format';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { CalendarClock } from '@lucide/svelte';

	let {
		entries = null,
		currentTime = null,
		freshness,
		density,
	}: {
		entries?: BackupScheduleEntry[] | null;
		currentTime?: string | null;
		freshness: DashboardHealthFreshness;
		density: DashboardDensity;
	} = $props();

	function hostOffset(timestamp: string | null): number | null {
		if (!timestamp) return null;
		const parsed = Date.parse(timestamp);
		return Number.isFinite(parsed) ? parsed - Date.now() : null;
	}

	let now = $state(new Date());
	let serverOffset = $state<number | null>(hostOffset(untrack(() => currentTime)));
	let hostNow = $derived(serverOffset === null ? null : new Date(now.getTime() + serverOffset));
	let visibleEntries = $derived((entries ?? []).slice(0, density === 'compact' ? 3 : 4));

	$effect(() => {
		serverOffset = hostOffset(currentTime);
		now = new Date();
	});

	onMount(() => {
		const timer = window.setInterval(() => now = new Date(), 30_000);
		return () => window.clearInterval(timer);
	});

	/**
	 * The calendar chip and the `Thu 18:47` label are explicit Intl component
	 * shapes, not a `dateStyle`/`timeStyle` pair, so they go through
	 * `formatComponents` — the point of the change is that the locale is the
	 * selected language, resolved at call time, not the browser's. The zone
	 * stays UTC (the engine records `next_run_at` in UTC) and the label keeps
	 * its deliberate 24-hour clock, independent of the `clock_24h` setting.
	 */
	function datePart(timestamp: string, part: 'day' | 'month'): string {
		return formatComponents(
			timestamp,
			part === 'day'
				? { day: '2-digit', timeZone: 'UTC' }
				: { month: 'short', timeZone: 'UTC' }
		);
	}

	function timeLabel(timestamp: string): string {
		return formatComponents(timestamp, {
			weekday: 'short',
			hour: '2-digit',
			minute: '2-digit',
			hourCycle: 'h23',
			timeZone: 'UTC',
		});
	}

	function relativeLabel(timestamp: string): string | null {
		if (!hostNow) return null;
		const minutes = Math.max(0, Math.ceil((new Date(timestamp).getTime() - hostNow.getTime()) / 60_000));
		if (minutes < 1) return i18n.t('dashboard.schedule.dueNow');
		if (minutes < 60) return i18n.t('dashboard.schedule.inMinutes', { minutes });
		const hours = Math.floor(minutes / 60);
		if (hours < 24) return i18n.t('dashboard.schedule.inHours', { hours, minutes: minutes % 60 });
		const days = Math.floor(hours / 24);
		return i18n.t('dashboard.schedule.inDays', { days, hours: hours % 24 });
	}
</script>

<Card class="h-full gap-0 overflow-hidden py-0">
	<CardContent class={density === 'compact' ? 'p-3' : 'p-4'}>
		<div class="mb-3 flex items-center justify-between gap-3">
			<div class="flex items-center gap-2">
				<CalendarClock class="h-4 w-4 text-primary" />
				<span class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{i18n.t('dashboard.schedule.title')}</span>
			</div>
			<div class="flex items-center gap-2 text-[0.68rem] font-medium text-muted-foreground">
				{#if freshness === 'refreshing'}<span>{i18n.t('dashboard.schedule.refreshing')}</span>{/if}
				{#if freshness === 'stale'}<span class="text-warning-foreground" role="status">{i18n.t('dashboard.schedule.stale')}</span>{/if}
				<span>{i18n.t('dashboard.schedule.nextCron')}</span>
			</div>
		</div>

		{#if freshness === 'loading'}
			<p class="text-sm text-muted-foreground">{i18n.t('dashboard.schedule.loading')}</p>
		{:else if freshness === 'unavailable' || entries === null}
			<p class="text-sm text-muted-foreground">{i18n.t('dashboard.schedule.unavailable')}</p>
		{:else if entries.length === 0}
			<div class="rounded-md border border-dashed border-border px-3 py-4 text-center">
				<p class="text-sm font-medium">{i18n.t('dashboard.schedule.none')}</p>
				<a href="/backups" class="mt-1 inline-block text-xs text-primary hover:underline">{i18n.t('dashboard.schedule.manage')}</a>
			</div>
		{:else}
			<div class="divide-y divide-border">
				{#each visibleEntries as entry}
					{@const relative = entry.next_run_at ? relativeLabel(entry.next_run_at) : null}
					<a href="/backups" class="flex items-center gap-3 py-2 first:pt-0 last:pb-0 outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-ring" title={entry.schedule_error ?? entry.schedule}>
						{#if entry.next_run_at}
							<div class="w-11 shrink-0 rounded-md border border-border bg-secondary/30 py-1 text-center leading-none">
								<div class="text-[0.6rem] font-semibold uppercase text-muted-foreground">{datePart(entry.next_run_at, 'month')}</div>
								<div class="mt-1 text-lg font-bold tabular-nums">{datePart(entry.next_run_at, 'day')}</div>
							</div>
						{:else}
							<div class="flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-amber-500/50 bg-amber-500/10 text-lg font-bold text-warning-foreground">!</div>
						{/if}
						<div class="min-w-0 flex-1">
							<div class="truncate text-sm font-semibold">{entry.profile_name}</div>
							{#if entry.next_run_at}
								<div class="mt-0.5 text-xs text-muted-foreground">{timeLabel(entry.next_run_at)}{relative ? ` - ${relative}` : ''}</div>
							{:else}
								<div class="mt-0.5 truncate text-xs text-warning-foreground">{entry.schedule_error ? i18n.t('dashboard.schedule.invalid') : i18n.t('dashboard.schedule.noFutureRuns')}</div>
							{/if}
						</div>
						{#if entry.last_run}
							{@const lastRun = entry.last_run.success ? i18n.t('dashboard.schedule.lastRunSucceeded') : i18n.t('dashboard.schedule.lastRunFailed')}
							<span class="h-2 w-2 shrink-0 rounded-full {entry.last_run.success ? 'bg-emerald-500' : 'bg-red-500'}" title={lastRun}>
								<span class="sr-only">{lastRun}</span>
							</span>
						{/if}
					</a>
				{/each}
			</div>
			{#if entries.length > visibleEntries.length}
				<a href="/backups" class="mt-3 block text-right text-xs text-primary hover:underline">{entries.length - visibleEntries.length === 1 ? i18n.t('dashboard.schedule.moreOne') : i18n.t('dashboard.schedule.moreMany', { count: entries.length - visibleEntries.length })}</a>
			{/if}
		{/if}
	</CardContent>
</Card>
