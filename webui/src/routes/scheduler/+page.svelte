<script lang="ts">
	/**
	 * General task scheduler — the WebUI half of `router/scheduler.rs`.
	 *
	 * The engine owns the grammar, the closed action set (scrub / backup profile /
	 * snapshot — never a shell command) and the run history; this page is the
	 * list, the create/edit dialog and two actions. It refreshes every
	 * `REFRESH_MS` while it is open because `next_run` moves as the poller fires;
	 * a closed page costs the engine nothing.
	 *
	 * All copy goes through `i18n.t(...)`; the pure view-model logic lives in
	 * `$lib/scheduler.ts` so it can be tested without mounting a component.
	 */
	import { onDestroy, onMount } from 'svelte';
	import {
		CalendarClock,
		History,
		Pause,
		Pencil,
		Play,
		Plus,
		RefreshCw,
		Trash2,
		X
	} from '@lucide/svelte';
	import { getClient } from '$lib/client';
	import { confirmDangerous } from '$lib/confirm-dangerous.svelte';
	import { error as toastError, errorMessage, success as toastSuccess } from '$lib/toast.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { canMutatePage, mutationDeniedReason } from '$lib/permissions';
	import {
		ACTION_IDS,
		REFRESH_MS,
		actionLabelKey,
		draftBody,
		draftError,
		draftFromTask,
		emptyDraft,
		enabledBadgeVariant,
		formatRunStamp,
		isOverdue,
		outcomeBadgeVariant,
		outcomeLabelKey,
		outcomeOf,
		runDetail,
		runWhen,
		scheduleText,
		sortedTasks,
		taskTarget,
		type RunRecord,
		type ScheduledTask,
		type TaskDraft
	} from '$lib/scheduler';
	import type { AuthMe } from '$lib/types';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { Card, CardContent } from '$lib/components/ui/card';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';

	const client = getClient();

	let tasks = $state<ScheduledTask[]>([]);
	let loading = $state(true);
	let loadError = $state<string | null>(null);
	let role = $state<string | null>(null);
	let scoped = $state(false);
	let busyId = $state<string | null>(null);
	let nowSeconds = $state(Math.floor(Date.now() / 1000));

	let editorOpen = $state(false);
	let editing = $state<ScheduledTask | null>(null);
	let saving = $state(false);
	let draft = $state<TaskDraft>(emptyDraft());

	let historyTask = $state<ScheduledTask | null>(null);
	let runs = $state<RunRecord[]>([]);
	let historyLoading = $state(false);

	let refreshTimer: ReturnType<typeof setInterval> | null = null;

	const ordered = $derived(sortedTasks(tasks));
	const canMutate = $derived(canMutatePage(role, 'scheduler', scoped));
	const denial = $derived(mutationDeniedReason(role, 'scheduler', scoped));
	const draftProblemKey = $derived(draftError(draft));
	const draftProblem = $derived(draftProblemKey ? i18n.t(draftProblemKey) : null);

	async function load() {
		try {
			tasks = await client.call<ScheduledTask[]>('scheduler.list');
			loadError = null;
		} catch (error) {
			// Keep the last good rows during a transient refresh failure.
			loadError = errorMessage(error);
		} finally {
			loading = false;
			nowSeconds = Math.floor(Date.now() / 1000);
		}
	}

	onMount(async () => {
		await Promise.all([
			load(),
			client
				.call<AuthMe>('auth.me')
				.then((identity) => {
					role = identity.role;
					scoped = identity.scoped;
				})
				.catch(() => {
					role = null;
					scoped = false;
				})
		]);
		refreshTimer = setInterval(() => void load(), REFRESH_MS);
	});

	onDestroy(() => {
		if (refreshTimer) clearInterval(refreshTimer);
		refreshTimer = null;
	});

	function openCreate() {
		editing = null;
		draft = emptyDraft();
		editorOpen = true;
	}

	function openEdit(task: ScheduledTask) {
		editing = task;
		draft = draftFromTask(task);
		editorOpen = true;
	}

	async function saveDraft() {
		if (!canMutate || draftProblemKey) return;
		saving = true;
		try {
			if (editing) {
				await client.call<ScheduledTask>('scheduler.update', {
					id: editing.id,
					...draftBody(draft)
				});
				toastSuccess(i18n.t('scheduler.updatedToast'));
			} else {
				await client.call<ScheduledTask>('scheduler.create', draftBody(draft));
				toastSuccess(i18n.t('scheduler.createdToast'));
			}
			editorOpen = false;
			editing = null;
			await load();
		} catch (error) {
			toastError(errorMessage(error));
		} finally {
			saving = false;
		}
	}

	async function runTask(task: ScheduledTask) {
		if (!canMutate) return;
		busyId = task.id;
		try {
			const record = await client.call<RunRecord>('scheduler.run', { id: task.id });
			if (record.success) {
				toastSuccess(i18n.t('scheduler.ranToast', { name: task.name }));
			} else {
				toastError(
					i18n.t('scheduler.runFailedToast', {
						name: task.name,
						detail: record.detail
					})
				);
			}
			await load();
		} catch (error) {
			toastError(errorMessage(error));
		} finally {
			busyId = null;
		}
	}

	async function toggleTask(task: ScheduledTask) {
		if (!canMutate) return;
		busyId = task.id;
		try {
			await client.call<ScheduledTask>('scheduler.update', {
				id: task.id,
				enabled: !task.enabled
			});
			await load();
		} catch (error) {
			toastError(errorMessage(error));
		} finally {
			busyId = null;
		}
	}

	async function deleteTask(task: ScheduledTask) {
		if (!canMutate) return;
		const confirmed = await confirmDangerous(
			i18n.t('scheduler.deleteConfirmTitle'),
			i18n.t('scheduler.deleteConfirmMessage'),
			task.name,
			{ confirmLabel: i18n.t('scheduler.delete') }
		);
		if (!confirmed) return;
		busyId = task.id;
		try {
			await client.call('scheduler.delete', { id: task.id });
			toastSuccess(i18n.t('scheduler.deletedToast', { name: task.name }));
			await load();
		} catch (error) {
			toastError(errorMessage(error));
		} finally {
			busyId = null;
		}
	}

	async function openHistory(task: ScheduledTask) {
		historyTask = task;
		runs = [];
		historyLoading = true;
		try {
			runs = await client.call<RunRecord[]>('scheduler.runs', { id: task.id, limit: 20 });
		} catch (error) {
			toastError(errorMessage(error));
		} finally {
			historyLoading = false;
		}
	}

	function closeHistory() {
		historyTask = null;
		runs = [];
	}

	function selectAction(action: string) {
		draft.action = action;
	}
</script>

<div class="mx-auto max-w-5xl space-y-6 p-4 sm:p-6" aria-busy={loading}>
	<div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
		<div>
			<h1 class="flex items-center gap-2 text-2xl font-semibold">
				<CalendarClock class="h-6 w-6" aria-hidden="true" />
				{i18n.t('nav.scheduler')}
			</h1>
			<p class="mt-1 text-sm text-muted-foreground">{i18n.t('scheduler.subtitle')}</p>
			<p class="mt-1 font-mono text-xs text-muted-foreground">{i18n.t('scheduler.grammarShort')}</p>
		</div>
		<div class="flex shrink-0 items-center gap-2">
			{#if loading}
				<RefreshCw class="h-4 w-4 animate-spin" aria-hidden="true" />
				<span class="sr-only">{i18n.t('scheduler.loading')}</span>
			{/if}
			<Button variant="outline" disabled={loading} onclick={() => void load()}>
				<RefreshCw class="h-4 w-4" aria-hidden="true" />
				{i18n.t('scheduler.refresh')}
			</Button>
			<Button disabled={!canMutate || saving} onclick={openCreate}>
				<Plus class="h-4 w-4" aria-hidden="true" />
				{i18n.t('scheduler.newTask')}
			</Button>
		</div>
	</div>

	{#if denial}
		<p class="text-xs text-muted-foreground" role="status">{denial}</p>
	{/if}

	{#if loadError}
		<Card>
			<CardContent class="py-4 text-sm text-muted-foreground" role="alert">
				{i18n.t('scheduler.loadError', { error: loadError ?? '' })}
				<Button size="sm" variant="outline" class="ml-2" onclick={() => void load()}>
					{i18n.t('common.retry')}
				</Button>
			</CardContent>
		</Card>
	{/if}

	{#if !loading && ordered.length === 0 && !loadError}
		<Card>
			<CardContent class="py-10 text-center text-sm text-muted-foreground">
				{i18n.t('scheduler.empty')}
			</CardContent>
		</Card>
	{:else}
		<ul class="space-y-3">
			{#each ordered as task (task.id)}
				<li>
					<Card>
						<CardContent class="space-y-3 pt-6" aria-busy={busyId === task.id}>
							<div class="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
								<div class="min-w-0 space-y-1">
									<div class="truncate font-medium" title={task.name}>{task.name}</div>
									<div class="truncate font-mono text-xs text-muted-foreground">
										{i18n.t('scheduler.scheduleLabel')}: {scheduleText(task)}
									</div>
								</div>
								<div class="flex shrink-0 flex-wrap items-center gap-2">
									<Badge variant={enabledBadgeVariant(task.enabled)}>
										{i18n.t(task.enabled ? 'scheduler.enabled' : 'scheduler.paused')}
									</Badge>
									<Badge variant={outcomeBadgeVariant(outcomeOf(task))}>
										{i18n.t(outcomeLabelKey(outcomeOf(task)))}
									</Badge>
									{#if isOverdue(task, nowSeconds)}
										<Badge variant="destructive">{i18n.t('scheduler.overdue')}</Badge>
									{/if}
								</div>
							</div>

							<dl class="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
								<div class="space-y-1">
									<dt class="text-xs text-muted-foreground">{i18n.t('scheduler.actionLabel')}</dt>
									<dd>{i18n.t(actionLabelKey(task.action))}</dd>
								</div>
								<div class="space-y-1">
									<dt class="text-xs text-muted-foreground">{i18n.t('scheduler.targetLabel')}</dt>
									<dd class="truncate font-mono text-xs" title={taskTarget(task)}>{taskTarget(task)}</dd>
								</div>
								<div class="space-y-1">
									<dt class="text-xs text-muted-foreground">{i18n.t('scheduler.lastRun')}</dt>
									<dd class="text-xs">
										{task.last_run ? formatRunStamp(task.last_run) : i18n.t('scheduler.never')}
									</dd>
								</div>
								<div class="space-y-1">
									<dt class="text-xs text-muted-foreground">{i18n.t('scheduler.nextRun')}</dt>
									<dd class="text-xs">{formatRunStamp(task.next_run)}</dd>
								</div>
							</dl>

							{#if task.last_detail}
								<p class="text-xs text-muted-foreground" title={task.last_detail}>
									{i18n.t('scheduler.detailLabel')}: {task.last_detail}
								</p>
							{/if}

							<div class="flex flex-wrap items-center gap-2">
								{#if canMutate}
									<Button
										size="sm"
										variant="secondary"
										disabled={busyId === task.id}
										onclick={() => void runTask(task)}
									>
										<Play class="h-4 w-4" aria-hidden="true" />
										{busyId === task.id ? i18n.t('scheduler.running') : i18n.t('scheduler.runNow')}
									</Button>
									<Button
										size="sm"
										variant="outline"
										disabled={busyId === task.id}
										onclick={() => void toggleTask(task)}
									>
										<Pause class="h-4 w-4" aria-hidden="true" />
										{i18n.t(task.enabled ? 'scheduler.pause' : 'scheduler.resume')}
									</Button>
									<Button
										size="sm"
										variant="outline"
										disabled={busyId === task.id}
										onclick={() => openEdit(task)}
									>
										<Pencil class="h-4 w-4" aria-hidden="true" />
										{i18n.t('scheduler.editTask')}
									</Button>
									<Button
										size="sm"
										variant="destructive"
										disabled={busyId === task.id}
										onclick={() => void deleteTask(task)}
									>
										<Trash2 class="h-4 w-4" aria-hidden="true" />
										{i18n.t('scheduler.delete')}
									</Button>
								{/if}
								<Button size="sm" variant="ghost" onclick={() => void openHistory(task)}>
									<History class="h-4 w-4" aria-hidden="true" />
									{i18n.t('scheduler.history')}
								</Button>
							</div>
						</CardContent>
					</Card>
				</li>
			{/each}
		</ul>
	{/if}

	<Dialog.Root open={editorOpen} onOpenChange={(open) => { if (!open) editorOpen = false; }}>
		<Dialog.Content class="flex max-h-[88dvh] w-[94vw] max-w-lg flex-col gap-0 bg-card p-0">
			<Dialog.Header class="border-b border-border px-4 py-3 pr-12">
				<Dialog.Title class="text-sm">
					{i18n.t(editing ? 'scheduler.editTitle' : 'scheduler.createTitle')}
				</Dialog.Title>
			</Dialog.Header>
			<div class="min-h-0 flex-1 space-y-4 overflow-auto p-4">
				<div class="space-y-2">
					<Label for="scheduler-name">{i18n.t('scheduler.nameLabel')}</Label>
					<Input
						id="scheduler-name"
						bind:value={draft.name}
						placeholder={i18n.t('scheduler.namePlaceholder')}
						autocomplete="off"
						disabled={!canMutate || saving}
					/>
				</div>

				<div class="space-y-2">
					<Label for="scheduler-schedule">{i18n.t('scheduler.scheduleLabel')}</Label>
					<Input
						id="scheduler-schedule"
						bind:value={draft.schedule}
						placeholder={i18n.t('scheduler.schedulePlaceholder')}
						autocomplete="off"
						spellcheck="false"
						class="font-mono"
						disabled={!canMutate || saving}
					/>
					<p class="text-xs text-muted-foreground">{i18n.t('scheduler.scheduleHint')}</p>
				</div>

				<div class="space-y-2">
					<span class="text-sm font-medium">{i18n.t('scheduler.actionLabel')}</span>
					<div class="flex flex-wrap gap-2">
						{#each ACTION_IDS as action (action)}
							<Button
								size="sm"
								variant={draft.action === action ? 'default' : 'outline'}
								disabled={!canMutate || saving}
								onclick={() => selectAction(action)}
							>
								{i18n.t(actionLabelKey(action))}
							</Button>
						{/each}
					</div>
					<p class="text-xs text-muted-foreground">
						{i18n.t(`scheduler.actionHint.${draft.action}`)}
					</p>
				</div>

				{#if draft.action === 'scrub' || draft.action === 'snapshot'}
					<div class="space-y-2">
						<Label for="scheduler-filesystem">{i18n.t('scheduler.filesystemLabel')}</Label>
						<Input
							id="scheduler-filesystem"
							bind:value={draft.filesystem}
							placeholder={i18n.t('scheduler.filesystemPlaceholder')}
							autocomplete="off"
							spellcheck="false"
							class="font-mono"
							disabled={!canMutate || saving}
						/>
					</div>
				{/if}

				{#if draft.action === 'snapshot'}
					<div class="space-y-2">
						<Label for="scheduler-subvolume">{i18n.t('scheduler.subvolumeLabel')}</Label>
						<Input
							id="scheduler-subvolume"
							bind:value={draft.subvolume}
							placeholder={i18n.t('scheduler.subvolumePlaceholder')}
							autocomplete="off"
							spellcheck="false"
							class="font-mono"
							disabled={!canMutate || saving}
						/>
					</div>
					<div class="space-y-2">
						<Label for="scheduler-prefix">{i18n.t('scheduler.prefixLabel')}</Label>
						<Input
							id="scheduler-prefix"
							bind:value={draft.prefix}
							placeholder={i18n.t('scheduler.prefixPlaceholder')}
							autocomplete="off"
							spellcheck="false"
							class="font-mono"
							disabled={!canMutate || saving}
						/>
					</div>
				{/if}

				{#if draft.action === 'backup_profile'}
					<div class="space-y-2">
						<Label for="scheduler-profile">{i18n.t('scheduler.profileLabel')}</Label>
						<Input
							id="scheduler-profile"
							bind:value={draft.profileId}
							placeholder={i18n.t('scheduler.profilePlaceholder')}
							autocomplete="off"
							spellcheck="false"
							class="font-mono"
							disabled={!canMutate || saving}
						/>
					</div>
				{/if}

				<div class="space-y-2">
					<span class="text-sm font-medium">{i18n.t('scheduler.enabledLabel')}</span>
					<div class="flex items-center gap-2">
						<Button
							size="sm"
							variant={draft.enabled ? 'default' : 'outline'}
							disabled={!canMutate || saving}
							onclick={() => (draft.enabled = true)}
						>
							{i18n.t('scheduler.enabled')}
						</Button>
						<Button
							size="sm"
							variant={draft.enabled ? 'outline' : 'default'}
							disabled={!canMutate || saving}
							onclick={() => (draft.enabled = false)}
						>
							{i18n.t('scheduler.paused')}
						</Button>
					</div>
					<p class="text-xs text-muted-foreground">{i18n.t('scheduler.enabledHint')}</p>
				</div>

				{#if draftProblem}
					<p class="text-sm text-destructive-foreground" role="alert">{draftProblem}</p>
				{/if}
			</div>
			<Dialog.Footer class="flex items-center justify-end gap-2 border-t border-border px-4 py-3">
				<Button variant="ghost" disabled={saving} onclick={() => (editorOpen = false)}>
					{i18n.t('scheduler.cancel')}
				</Button>
				<Button disabled={!canMutate || saving || !!draftProblemKey} onclick={() => void saveDraft()}>
					{saving
						? i18n.t('scheduler.saving')
						: i18n.t(editing ? 'scheduler.save' : 'scheduler.create')}
				</Button>
			</Dialog.Footer>
		</Dialog.Content>
	</Dialog.Root>

	<Dialog.Root open={historyTask !== null} onOpenChange={(open) => { if (!open) closeHistory(); }}>
		<Dialog.Content class="flex max-h-[80dvh] w-[94vw] max-w-2xl flex-col gap-0 bg-card p-0">
			<Dialog.Header class="border-b border-border px-4 py-3 pr-12">
				<Dialog.Title class="text-sm">
					{i18n.t('scheduler.historyTitle', { name: historyTask?.name ?? '' })}
				</Dialog.Title>
			</Dialog.Header>
			<div class="min-h-0 flex-1 overflow-auto p-4">
				{#if historyLoading}
					<p class="text-sm text-muted-foreground">{i18n.t('scheduler.historyLoading')}</p>
				{:else if runs.length === 0}
					<p class="text-sm text-muted-foreground">{i18n.t('scheduler.historyEmpty')}</p>
				{:else}
					<ul class="space-y-3">
						{#each runs as run (run.id)}
							<li class="space-y-1 border-b border-border pb-3 last:border-b-0">
								<div class="flex flex-wrap items-center gap-2">
									<Badge variant={run.success ? 'secondary' : 'destructive'}>
										{i18n.t(run.success ? 'scheduler.outcome.success' : 'scheduler.outcome.failure')}
									</Badge>
									<span class="text-xs text-muted-foreground">{runWhen(run)}</span>
									<span class="text-xs text-muted-foreground">
										{i18n.t('scheduler.triggerLabel')}:
										{i18n.t(`scheduler.trigger.${run.trigger}`)}
									</span>
								</div>
								<p class="break-words font-mono text-xs text-muted-foreground">{runDetail(run)}</p>
							</li>
						{/each}
					</ul>
				{/if}
			</div>
			<Dialog.Footer class="flex items-center justify-between gap-2 border-t border-border px-4 py-3">
				<span class="text-xs text-muted-foreground">
					{historyTask ? i18n.t(actionLabelKey(historyTask.action)) : ''}
				</span>
				<Button variant="outline" onclick={closeHistory}>
					<X class="h-4 w-4" aria-hidden="true" />
					{i18n.t('scheduler.close')}
				</Button>
			</Dialog.Footer>
		</Dialog.Content>
	</Dialog.Root>
</div>
