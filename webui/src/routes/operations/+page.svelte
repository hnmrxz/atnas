<script lang="ts">
	import { onMount, onDestroy, tick } from 'svelte';
	import { getClient } from '$lib/client';
	import { withToast } from '$lib/toast.svelte';
	import { confirm } from '$lib/confirm.svelte';
	import type { AuthMe, Operation, ScrubScheduleStatus } from '$lib/types';
	import { operationDetail, operationKey, operationKindLabel } from '$lib/operations';
	import {
		diffOperationSnapshots,
		formatOperationTransitions,
		operationSnapshots,
		type OperationStateSnapshot
	} from '$lib/operation-announcements';
	import ProgressBar from '$lib/components/ProgressBar.svelte';
	import LiveRegion from '$lib/components/LiveRegion.svelte';
	import {
		formatUtcTimestamp,
		scrubSchedulePreset,
		scrubScheduleSummary,
		scrubScheduleValue,
		type ScrubSchedulePreset,
	} from '$lib/scrubSchedule';
	import { Button } from '$lib/components/ui/button';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { RefreshCw } from '@lucide/svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import PageHeader from '$lib/components/ui/page-header.svelte';
	import { formatDateTime } from '$lib/format';

	let operations: Operation[] = $state([]);
	let loading = $state(true);
	let loadError = $state<string | null>(null);
	let busy = $state<string | null>(null);
	let isAdmin = $state(false);
	let editingSchedule = $state<string | null>(null);
	let schedulePreset = $state<ScrubSchedulePreset>('manual');
	let customSchedule = $state('');
	let savingSchedule = $state(false);
	let scheduleSelect = $state<HTMLSelectElement | null>(null);
	let scheduleTrigger: HTMLElement | null = null;
	let pollInterval: ReturnType<typeof setInterval> | null = null;
	// Silence on the first load: the operator did not witness those operations
	// starting. After that, only a real transition updates the live region.
	let previousSnapshots: OperationStateSnapshot[] | null = null;
	let operationAnnouncement = $state('');
	let hasVisibleScheduleEditor = $derived(
		editingSchedule !== null && operations.some((op) => opKey(op) === editingSchedule)
	);
	let customScheduleInvalid = $derived(
		schedulePreset === 'custom' && scrubScheduleValue(schedulePreset, customSchedule) === undefined
	);

	const client = getClient();

	// Stable key per operation so the busy-state and {#each} track correctly.
	// The shared helper keeps this in lockstep with the shell's announcer.
	function opKey(op: Operation): string {
		return operationKey(op.kind, op.fs, op.target);
	}

	function scheduleEditorId(op: Operation): string {
		return `scrub-schedule-editor-${encodeURIComponent(opKey(op))}`;
	}

	async function load() {
		try {
			const next = await client.call<Operation[]>('system.operations.list');
			const edited = editingSchedule === null
				? undefined
				: operations.find((op) => opKey(op) === editingSchedule);
			operations = edited && !next.some((op) => opKey(op) === editingSchedule)
				? [...next, edited]
				: next;
			const snapshots = operationSnapshots(operations);
			const message = formatOperationTransitions(
				diffOperationSnapshots(previousSnapshots, snapshots)
			);
			if (message) operationAnnouncement = message;
			previousSnapshots = snapshots;
			loadError = null;
		} catch (e) {
			// Keep the last good rows during transient poll failures.
			loadError = e instanceof Error ? e.message : String(e);
		}
		loading = false;
	}

	onMount(() => {
		load();
		client.call<AuthMe>('auth.me')
			.then((identity) => { isAdmin = identity.role === 'admin'; })
			.catch(() => { isAdmin = false; });
		// Poll fairly often — scrub progress and pause/resume should feel live.
		pollInterval = setInterval(load, 4000);
	});
	onDestroy(() => {
		if (pollInterval) clearInterval(pollInterval);
	});

	function stateClass(state: string): string {
		return (
			{
				running: 'text-warning-foreground',
				active: 'text-warning-foreground',
				idle: 'text-success-foreground',
				paused: 'text-muted-foreground',
			}[state] ?? 'text-muted-foreground'
		);
	}

	function stateLabel(state: string): string {
		const keys: Record<string, string> = {
			running: 'operations.stateRunning',
			active: 'operations.stateActive',
			idle: 'operations.stateIdle',
			paused: 'operations.statePaused'
		};
		return keys[state] ? i18n.t(keys[state]) : state;
	}

	async function act(op: Operation) {
		const key = opKey(op);
		if (op.control === 'cancel') {
			const title =
				op.kind === 'scrub'
					? i18n.t('operations.confirmCancelScrub', { fs: op.fs })
					: i18n.t(
							op.kind === 'remove'
								? 'operations.confirmCancelRemove'
								: 'operations.confirmCancelEvacuate',
							{ target: String(op.target ?? ''), fs: op.fs }
						);
			const body =
				op.kind === 'scrub'
					? i18n.t('operations.cancelScrubBody')
					: i18n.t('operations.cancelDeviceBody');
			if (!(await confirm(title, body))) return;
		}

		busy = key;
		const method =
			op.kind === 'scrub'
				? op.control === 'start'
					? 'fs.scrub.start'
					: 'fs.scrub.cancel'
				: op.kind === 'evacuate' || op.kind === 'remove'
					? 'fs.device.evacuate.cancel'
					: op.kind === 'reconcile'
						? op.control === 'resume'
							? 'fs.reconcile.enable'
							: 'fs.reconcile.disable'
						: op.control === 'resume'
							? 'fs.copygc.enable'
							: 'fs.copygc.disable';
		const params =
			op.kind === 'evacuate' || op.kind === 'remove'
				? { filesystem: op.fs, device: op.target }
				: op.kind === 'scrub' && op.control === 'cancel'
					? { name: op.fs, run_id: op.run_id }
					: { name: op.fs };

		const verb =
			op.control === 'start'
				? i18n.t('operations.verbStarted')
				: op.control === 'cancel'
					? i18n.t('operations.verbCancelled')
					: op.control === 'resume'
						? i18n.t('operations.verbResumed')
						: i18n.t('operations.verbPaused');
		const ok = await withToast(
			() => client.call(method, params),
			i18n.t('operations.toastResult', { kind: operationKindLabel(op.kind), fs: op.fs, verb })
		);
		if (ok !== undefined) await load();
		busy = null;
	}

	function actionLabel(op: Operation): string {
		return (
			{
				start: i18n.t('operations.actionStart'),
				cancel: i18n.t('operations.actionCancel'),
				pause: i18n.t('operations.actionPause'),
				resume: i18n.t('operations.actionResume')
			}[op.control] ?? ''
		);
	}

	async function openScheduleEditor(op: Operation, trigger: HTMLElement) {
		const schedule = op.schedule?.trim() ?? '';
		scheduleTrigger = trigger;
		editingSchedule = opKey(op);
		schedulePreset = scrubSchedulePreset(schedule);
		customSchedule = schedule;
		await tick();
		scheduleSelect?.focus();
	}

	async function closeScheduleEditor() {
		const trigger = scheduleTrigger;
		editingSchedule = null;
		schedulePreset = 'manual';
		customSchedule = '';
		scheduleSelect = null;
		await tick();
		trigger?.focus();
		scheduleTrigger = null;
	}

	async function saveSchedule(op: Operation) {
		const schedule = scrubScheduleValue(schedulePreset, customSchedule);
		if (schedule === undefined) return;
		savingSchedule = true;
		const updated = await withToast(
			() => client.call<ScrubScheduleStatus>('fs.scrub.schedule.update', {
				name: op.fs,
				schedule,
			}),
			i18n.t('operations.scheduleUpdated', { fs: op.fs })
		);
		savingSchedule = false;
		if (updated === undefined) return;
		await closeScheduleEditor();
		await load();
	}
</script>

<div class="mx-auto max-w-4xl p-4 sm:p-6" aria-busy={loading}>
	<PageHeader title={i18n.t('nav.operations')} />

<LiveRegion message={operationAnnouncement} />
	<p class="mb-6 flex items-center gap-2 text-muted-foreground">
		<span>{i18n.t('operations.subtitle')}</span>
		{#if loading}
			<RefreshCw class="h-4 w-4 animate-spin text-muted-foreground" aria-hidden="true" />
			<span class="sr-only">{i18n.t('operations.loading')}</span>
		{/if}
	</p>

	{#if !loading && operations.length === 0 && loadError}
		<Card>
			<CardContent class="flex flex-col items-center py-10 text-center text-muted-foreground" role="alert">
				{i18n.t('operations.loadError', { error: loadError ?? '' })}
				<Button size="sm" class="mt-2" onclick={() => void load()}>{i18n.t('common.retry')}</Button>
			</CardContent>
		</Card>
	{:else if !loading && operations.length === 0}
		<Card>
			<CardContent class="py-10 text-center text-muted-foreground">
				{i18n.t('operations.empty')}
			</CardContent>
		</Card>
	{:else}
		<div class="space-y-2">
			{#each operations as op (opKey(op))}
				<Card>
					<CardContent class="py-3" aria-busy={busy === opKey(op)}>
						<div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4">
							<div class="w-full shrink-0 sm:w-28">
								<div class="text-sm font-semibold">{operationKindLabel(op.kind)}</div>
								{#if op.fs}
									<div class="truncate font-mono text-xs text-muted-foreground" title={op.fs}>
										{op.fs}
									</div>
								{/if}
							</div>
							<div class="min-w-0 flex-1">
								<div
									class="truncate text-sm"
									title={op.kind === 'scrub' && op.state !== 'running' && op.last_run_at != null
										? formatDateTime(op.last_run_at * 1000)
										: undefined}
								>{operationDetail(op)}</div>
								<div class="text-xs {stateClass(op.state)}">{stateLabel(op.state)}</div>
								{#if op.kind === 'scrub'}
									{#if op.schedule_error}
										<div class="mt-1 break-words text-xs text-destructive-foreground" role="status">
											{op.schedule ? i18n.t('operations.invalidSchedule') : i18n.t('operations.scheduleUnavailable')}: {op.schedule_error}
										</div>
									{:else}
										<div class="mt-1 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
											<span class={scrubSchedulePreset(op.schedule) === 'custom' ? 'min-w-0 max-w-full break-all' : ''}>
												{scrubScheduleSummary(op.schedule)}
											</span>
											{#if op.next_run_at}
												<span>{i18n.t('operations.nextCron', { when: formatUtcTimestamp(op.next_run_at) })}</span>
											{/if}
										</div>
									{/if}
								{/if}
								{#if op.progress_percent != null}
									<ProgressBar
										value={op.progress_percent}
										label={i18n.t('operations.progressAria', {
											kind: operationKindLabel(op.kind),
											fs: op.fs
										})}
										valueText={i18n.t('operations.progressValue', {
											percent: Math.round(op.progress_percent)
										})}
										trackClass="mt-1 h-1.5 w-full overflow-hidden rounded bg-muted"
										barClass="bg-warning"
									/>
								{/if}
							</div>
							<div class="flex shrink-0 items-center gap-2 self-end sm:self-auto">
								{#if isAdmin && op.kind === 'scrub'}
									<Button
										variant="ghost-border"
										size="xs"
										disabled={hasVisibleScheduleEditor || savingSchedule}
										aria-label={i18n.t('operations.scheduleAria', { fs: op.fs })}
										aria-expanded={editingSchedule === opKey(op)}
										aria-controls={editingSchedule === opKey(op) ? scheduleEditorId(op) : undefined}
										onclick={(event) => openScheduleEditor(op, event.currentTarget)}
									>
																				{i18n.t('operations.schedule')}
									</Button>
								{/if}
								{#if op.control !== 'none'}
									<Button
										variant={op.control === 'cancel' ? 'destructive' : op.control === 'start' ? 'default' : 'outline'}
										size="sm"
										disabled={busy === opKey(op)}
										onclick={() => act(op)}
									>
										{actionLabel(op)}
									</Button>
								{/if}
							</div>
						</div>

						{#if editingSchedule === opKey(op)}
							<div id={scheduleEditorId(op)} class="mt-3 border-t border-border pt-3">
								<div class="grid gap-3 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
									<label class="text-xs font-medium">
										{i18n.t('operations.schedule')}
										<select
											bind:this={scheduleSelect}
											bind:value={schedulePreset}
											disabled={savingSchedule}
											class="mt-1 h-8 w-full rounded-md border border-input bg-background px-2 text-sm"
										>
											<option value="manual">{i18n.t('operations.manualOnly')}</option>
											<option value="daily">{i18n.t('operations.daily')}</option>
											<option value="weekly">{i18n.t('operations.weekly')}</option>
											<option value="monthly">{i18n.t('operations.monthly')}</option>
											<option value="custom">{i18n.t('operations.custom')}</option>
										</select>
									</label>
									{#if schedulePreset === 'custom'}
										<label class="text-xs font-medium">
											{i18n.t('operations.cronExpression')}
											<input
												type="text"
												bind:value={customSchedule}
												disabled={savingSchedule}
												aria-invalid={customScheduleInvalid}
												aria-describedby={customScheduleInvalid
													? `${scheduleEditorId(op)}-custom-help ${scheduleEditorId(op)}-custom-error`
													: `${scheduleEditorId(op)}-custom-help`}
												autocomplete="off"
												spellcheck="false"
												placeholder="0 2 * * *"
												class="mt-1 h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-sm"
											/>
											<span id={`${scheduleEditorId(op)}-custom-help`} class="mt-1 block font-normal text-muted-foreground">{i18n.t('operations.cronHelp')}</span>
											{#if customScheduleInvalid}
												<span id={`${scheduleEditorId(op)}-custom-error`} class="mt-1 block font-normal text-destructive-foreground" role="alert">{i18n.t('operations.cronError')}</span>
											{/if}
										</label>
									{/if}
								</div>
								<div class="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
									<p class="text-xs text-muted-foreground">{i18n.t('operations.scheduleNote')}</p>
									<div class="flex justify-end gap-2">
										<Button variant="secondary" size="xs" disabled={savingSchedule} onclick={closeScheduleEditor}>{i18n.t('common.cancel')}</Button>
										<Button size="xs" disabled={savingSchedule || customScheduleInvalid} onclick={() => saveSchedule(op)}>{savingSchedule ? i18n.t('operations.saving') : i18n.t('common.save')}</Button>
									</div>
								</div>
							</div>
						{/if}
					</CardContent>
				</Card>
			{/each}
		</div>
	{/if}
</div>
