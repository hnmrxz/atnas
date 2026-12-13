<script lang="ts">
	/**
	 * Snapshots — browse a past bcachefs snapshot as if it were a folder and pull
	 * one file or folder back into the live filesystem.
	 *
	 * The engine owns every safety rule (`router/snapshot_files.rs`): which
	 * directory a snapshot really is, that a name cannot be a path, that a
	 * destination stays inside the same filesystem and outside every snapshot, and
	 * that an existing file is refused unless the operator asked to replace it.
	 * This page is the three pickers, the listing and the restore form.
	 *
	 * A restore is a background job, not a request: the engine returns a job and
	 * the copy runs detached, so a 40 GB folder does not hold the socket open.
	 * Polling is deliberately conditional (`shouldKeepPolling`): every 2 s while a
	 * restore runs, and not at all once the list is terminal.
	 */
	import { onDestroy, onMount } from 'svelte';
	import { Eye, FolderOpen, History, Lock, Pencil, Plus, RefreshCw, RotateCcw, ShieldCheck, Trash2, Undo2 } from '@lucide/svelte';
	import { getClient } from '$lib/client';
	import { confirmDangerous } from '$lib/confirm-dangerous.svelte';
	import { withToast, error as toastError, errorMessage, success as toastSuccess } from '$lib/toast.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { formatBytes, formatDate, formatDateTime } from '$lib/format';
	import { canMutatePage } from '$lib/permissions';
	import {
		MAX_DELETIONS_PER_RUN,
		applyBody,
		applyConfirmMessage,
		applyNeedsAttention,
		applySummary,
		confirmationExpected,
		deferredCount,
		deletionsInOneRun,
		draftBody,
		draftError,
		draftFromPolicy,
		draftMatchesPolicy,
		emptyDraft,
		entryReasons,
		entryWhen,
		keyBody,
		lastApplyText,
		planCounts,
		policyKey,
		ruleSummary,
		sortedPolicies,
		type ApplyReport,
		type PolicyDraft,
		type RetentionPlan,
		type SnapshotPolicy
	} from '$lib/snapshot-policy';
	import {
		RESTORE_POLL_MS,
		entryDetail,
		flattenEntries,
		leafName,
		parentPath,
		restoreBadgeVariant,
		restoreDestination,
		restorePercent,
		restoreProgressText,
		restoreStateLabelKey,
		shouldKeepPolling,
		snapshotLabel,
		sortedRestores,
		trailForListing,
		type SnapshotInfo,
		type SnapshotListing,
		type SnapshotRestoreJob,
		type SnapshotRow
	} from '$lib/snapshot-files';
	import type { AuthMe, Filesystem, Snapshot } from '$lib/types';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { Card, CardContent } from '$lib/components/ui/card';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import PathPicker from '$lib/components/PathPicker.svelte';
	import ProgressBar from '$lib/components/ProgressBar.svelte';

	const client = getClient();

	// `i18n.t` reads `this.locale`, so hand the pure formatters a bound wrapper.
	const t = (key: string, params?: Record<string, string | number>) => i18n.t(key, params);
	const bytes = (value: number) => formatBytes(value);
	// The engine reports Unix **seconds**; `Intl` takes milliseconds.
	const dateText = (epochSeconds: number) => formatDate(epochSeconds * 1000);

	let filesystems = $state<Filesystem[]>([]);
	let filesystem = $state('');
	let snapshots = $state<SnapshotInfo[]>([]);
	let snapshot = $state<SnapshotInfo | null>(null);
	let listing = $state<SnapshotListing | null>(null);
	let selected = $state<SnapshotRow | null>(null);
	let destination = $state('');
	let overwrite = $state(false);
	let pickerOpen = $state(false);
	let jobs = $state<SnapshotRestoreJob[]>([]);
	/** False until `snapshot_files.restore.status` has answered once, so the page
	 *  never claims "no restore has run" about a registry it has not read. */
	let jobsLoaded = $state(false);
	let loading = $state(true);
	let snapshotsLoading = $state(false);
	let listingLoading = $state(false);
	let submitting = $state(false);
	let loadError = $state<string | null>(null);
	let role = $state<string | null>(null);
	let scoped = $state(false);
	let pollTimer: ReturnType<typeof setTimeout> | null = null;

	// ── retention policies ──
	// The plan the operator is shown and the plan `apply` executes are the same
	// object, because both come from `snapshot_policy.preview` for a *saved*
	// policy. The editor never previews an unsaved draft.
	let policies = $state<SnapshotPolicy[]>([]);
	let policiesLoaded = $state(false);
	let policiesLoading = $state(false);
	let policyError = $state<string | null>(null);
	/** The policy being edited, or null when the editor is creating one. */
	let editingPolicy = $state<SnapshotPolicy | null>(null);
	let policyDraft = $state<PolicyDraft | null>(null);
	let savingPolicy = $state(false);
	/** Key (`filesystem/subvolume`) of the policy whose call is in flight. */
	let busyPolicy = $state<string | null>(null);
	let plan = $state<RetentionPlan | null>(null);
	let planPolicy = $state<SnapshotPolicy | null>(null);

	const rows = $derived(listing ? flattenEntries(listing.entries, listing.path) : []);
	const trail = $derived(listing ? trailForListing(listing) : []);
	const canMutate = $derived(canMutatePage(role, 'snapshots', scoped));
	const destinationPath = $derived(
		selected ? restoreDestination(destination, selected.path) : ''
	);
	const canRestore = $derived(
		canMutate && selected !== null && destinationPath.length > 0 && !submitting
	);
	const orderedJobs = $derived(sortedRestores(jobs));
	const orderedPolicies = $derived(sortedPolicies(policies));
	const policyDraftProblemKey = $derived(policyDraft ? draftError(policyDraft) : null);
	const policyDraftProblem = $derived(policyDraftProblemKey ? i18n.t(policyDraftProblemKey) : null);
	const policyDraftDirty = $derived(
		policyDraft !== null && editingPolicy !== null && !draftMatchesPolicy(policyDraft, editingPolicy)
	);
	const planCountsView = $derived(plan ? planCounts(plan) : null);
	const planEntries = $derived(plan ? plan.delete.length : 0);
	const planOneRun = $derived(plan ? deletionsInOneRun(plan) : 0);
	const planDeferred = $derived(plan ? deferredCount(plan) : 0);

	async function loadFilesystems() {
		try {
			const all = await client.call<Filesystem[]>('fs.list');
			filesystems = all.filter((entry) => entry.mounted);
			loadError = null;
			const first = filesystems[0];
			if (first) await chooseFilesystem(first.name);
		} catch (error) {
			loadError = error instanceof Error ? error.message : String(error);
		} finally {
			loading = false;
		}
	}

	async function chooseFilesystem(name: string) {
		filesystem = name;
		snapshot = null;
		listing = null;
		selected = null;
		snapshots = [];
		await Promise.all([loadSnapshots(), loadPolicies(), loadLocks()]);
	}

	/**
	 * Snapshot write-once locks.
	 *
	 * This page is where a retention policy is configured, so it is exactly the
	 * page where "the policy will not touch this one" has to be visible. The
	 * engine already keeps locked snapshots out of every plan and marks them
	 * `locked`; showing the badge here is what turns that into an explanation
	 * instead of a surprise.
	 */
	type SnapshotLock = {
		filesystem: string;
		subvolume: string;
		snapshot: string;
		locked_until: number;
		reason?: string | null;
		active: boolean;
	};

	let locks = $state<SnapshotLock[]>([]);
	const lockKey = (filesystem: string, subvolume: string, snapshot: string) =>
		`${filesystem}|${subvolume}|${snapshot}`;
	const lockBySnapshot = $derived(
		new Map(locks.map((lock) => [lockKey(lock.filesystem, lock.subvolume, lock.snapshot), lock]))
	);

	async function loadLocks() {
		try {
			locks = await client.call<SnapshotLock[]>('snapshot.lock.list', {});
		} catch {
			// A failed lock read must not hide the page; without it the badges are
			// missing but every number below is still the engine's.
			locks = [];
		}
	}

	function lockFor(entry: { filesystem: string; subvolume: string; name: string }): SnapshotLock | undefined {
		return lockBySnapshot.get(lockKey(entry.filesystem, entry.subvolume, entry.name));
	}

	async function loadSnapshots() {
		if (!filesystem) return;
		snapshotsLoading = true;
		try {
			const all = await client.call<Snapshot[]>('snapshot.list', { filesystem });			// Newest first: the snapshot people want back is almost always the most
			// recent one that is still older than their mistake.
			snapshots = all
				.map((entry) => ({
					name: entry.name,
					subvolume: entry.subvolume,
					filesystem: entry.filesystem,
					path: entry.path,
					read_only: entry.read_only,
					created_at: (entry as { created_at?: number | null }).created_at ?? null
				}))
				.sort((left, right) => {
					const byTime = (right.created_at ?? 0) - (left.created_at ?? 0);
					return byTime !== 0 ? byTime : left.name.localeCompare(right.name);
				});
			loadError = null;
			const first = snapshots[0];
			if (first) await chooseSnapshot(first);
		} catch (error) {
			loadError = error instanceof Error ? error.message : String(error);
			snapshots = [];
		} finally {
			snapshotsLoading = false;
		}
	}

	async function chooseSnapshot(entry: SnapshotInfo) {
		snapshot = entry;
		listing = null;
		selected = null;
		await browse('');
	}

	async function browse(path: string) {
		if (!snapshot) return;
		listingLoading = true;
		try {
			const result = await client.call<SnapshotListing>('snapshot_files.list', {
				filesystem,
				snapshot: snapshot.name,
				subvolume: snapshot.subvolume,
				path
			});
			listing = result;
			loadError = null;
		} catch (error) {
			// Keep the previous listing rather than blanking the page on one bad hop.
			loadError = error instanceof Error ? error.message : String(error);
		} finally {
			listingLoading = false;
		}
	}

	function activate(row: SnapshotRow) {
		if (row.is_dir) {
			void browse(row.path);
		} else {
			selected = row;
		}
	}

	function goUp() {
		if (!listing) return;
		void browse(parentPath(listing.path));
	}

	async function loadJobs() {
		if (!filesystem) return;
		try {
			jobs = await client.call<SnapshotRestoreJob[]>('snapshot_files.restore.status', {
				filesystem
			});
			jobsLoaded = true;
		} catch {
			// A transient poll failure must not wipe the list.
		}
	}

	function stopPolling() {
		if (pollTimer) {
			clearTimeout(pollTimer);
			pollTimer = null;
		}
	}

	/** Poll only while a restore is running; stops on its own. */
	function schedulePoll() {
		stopPolling();
		if (!shouldKeepPolling(jobs)) return;
		pollTimer = setTimeout(async () => {
			await loadJobs();
			schedulePoll();
		}, RESTORE_POLL_MS);
	}

	async function restore() {
		if (!canRestore || !snapshot || !selected) return;
		// Narrowed locals: the closure below runs after an await, so the guard's
		// narrowing of `snapshot`/`selected` does not survive into it.
		const target = snapshot;
		const entry = selected;
		submitting = true;
		const started = await withToast(
			() =>
				client.call<SnapshotRestoreJob>('snapshot_files.restore', {
					filesystem,
					snapshot: target.name,
					subvolume: target.subvolume,
					source_path: entry.path,
					destination_path: destinationPath,
					overwrite
				}),
			i18n.t('snapshots.queuedToast')
		);
		submitting = false;
		if (started === undefined) return;
		await loadJobs();
		schedulePoll();
	}

	// ── retention policy actions ──

	async function loadPolicies() {
		if (!filesystem) {
			policies = [];
			policiesLoaded = true;
			return;
		}
		policiesLoading = true;
		try {
			policies = await client.call<SnapshotPolicy[]>('snapshot_policy.get', { filesystem });
			policyError = null;
		} catch (error) {
			// Keep the previous rows: a transient failure must not look like
			// "this filesystem has no policies".
			policyError = errorMessage(error);
		} finally {
			policiesLoading = false;
			policiesLoaded = true;
		}
	}

	function openNewPolicy() {
		editingPolicy = null;
		policyDraft = emptyDraft(filesystem, '');
	}

	function openPolicyEditor(policy: SnapshotPolicy) {
		editingPolicy = policy;
		policyDraft = draftFromPolicy(policy);
	}

	function closePolicyEditor() {
		policyDraft = null;
		editingPolicy = null;
	}

	async function savePolicy() {
		if (!canMutate || !policyDraft || policyDraftProblemKey) return;
		savingPolicy = true;
		try {
			await client.call<SnapshotPolicy>('snapshot_policy.set', draftBody(policyDraft));
			toastSuccess(i18n.t('snapshots.policy.savedToast'));
			closePolicyEditor();
			await loadPolicies();
		} catch (error) {
			toastError(errorMessage(error));
		} finally {
			savingPolicy = false;
		}
	}

	async function deletePolicy(policy: SnapshotPolicy) {
		if (!canMutate) return;
		const confirmed = await confirmDangerous(
			i18n.t('snapshots.policy.deleteConfirmTitle'),
			i18n.t('snapshots.policy.deleteConfirmMessage'),
			policy.subvolume,
			{ confirmLabel: i18n.t('snapshots.policy.delete') }
		);
		if (!confirmed) return;
		busyPolicy = policyKey(policy);
		try {
			await client.call('snapshot_policy.delete', keyBody(policy));
			toastSuccess(i18n.t('snapshots.policy.deletedToast'));
			if (planPolicy && policyKey(planPolicy) === policyKey(policy)) {
				plan = null;
				planPolicy = null;
			}
			await loadPolicies();
		} catch (error) {
			toastError(errorMessage(error));
		} finally {
			busyPolicy = null;
		}
	}

	/** Read-only: the engine computes the plan and touches nothing. */
	async function previewPolicy(policy: SnapshotPolicy) {
		busyPolicy = policyKey(policy);
		try {
			plan = await client.call<RetentionPlan>('snapshot_policy.preview', keyBody(policy));
			planPolicy = policy;
		} catch (error) {
			toastError(
				i18n.t('snapshots.policy.previewFailed', { error: errorMessage(error) })
			);
		} finally {
			busyPolicy = null;
		}
	}

	/**
	 * Apply. The confirmation comes *after* a fresh preview, so the number the
	 * dialog names is the number this run will delete — never a stale plan and
	 * never a count the engine would cap differently.
	 */
	async function applyPolicy(policy: SnapshotPolicy) {
		if (!canMutate) return;
		busyPolicy = policyKey(policy);
		try {
			const current = await client.call<RetentionPlan>('snapshot_policy.preview', keyBody(policy));
			plan = current;
			planPolicy = policy;
			if (current.delete.length === 0) {
				toastSuccess(i18n.t('snapshots.policy.deleteEmpty'));
				return;
			}
			const confirmed = await confirmDangerous(
				i18n.t('snapshots.policy.applyConfirmTitle'),
				applyConfirmMessage(current, t),
				confirmationExpected(policy),
				{ confirmLabel: i18n.t('snapshots.policy.apply') }
			);
			if (!confirmed) return;
			const report = await client.call<ApplyReport>('snapshot_policy.apply', applyBody(policy));
			if (applyNeedsAttention(report)) {
				toastError(applySummary(report, t));
			} else {
				toastSuccess(applySummary(report, t));
			}
			await Promise.all([loadPolicies(), loadSnapshots(), loadJobs()]);
			// Keep the open plan honest: show what is left, not what was there
			// before the run.
			if (planPolicy) {
				plan = await client.call<RetentionPlan>('snapshot_policy.preview', keyBody(policy));
			}
		} catch (error) {
			toastError(
				i18n.t('snapshots.policy.applyFailedToast', { error: errorMessage(error) })
			);
		} finally {
			busyPolicy = null;
		}
	}

	onMount(async () => {
		await Promise.all([
			loadFilesystems(),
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
		await loadJobs();
		schedulePoll();
		// Policies load with the first filesystem; doing it here too covers the
		// no-filesystem case, so the section never claims "loading" forever.
		await loadPolicies();
	});

	onDestroy(stopPolling);
</script>

<div class="mx-auto max-w-6xl space-y-6 p-4 sm:p-6" aria-busy={loading}>
	<div>
		<h1 class="flex items-center gap-2 text-2xl font-semibold">
			<History class="h-6 w-6" aria-hidden="true" />
			{i18n.t('nav.snapshots')}
		</h1>
		<p class="mt-1 flex items-center gap-2 text-sm text-muted-foreground">
			<span>{i18n.t('snapshots.subtitle')}</span>
			{#if loading || snapshotsLoading || listingLoading}
				<RefreshCw class="h-4 w-4 animate-spin" aria-hidden="true" />
				<span class="sr-only">{i18n.t('snapshots.loading')}</span>
			{/if}
		</p>
	</div>

	{#if loadError}
		<Card>
			<CardContent class="py-4 text-sm text-muted-foreground" role="alert">
				{i18n.t('snapshots.loadError', { error: loadError ?? '' })}
				<Button size="sm" variant="outline" class="ml-2" onclick={() => void loadFilesystems()}>
					{i18n.t('common.retry')}
				</Button>
			</CardContent>
		</Card>
	{/if}

	<Card>
		<CardContent class="space-y-4 pt-6">
			<div class="space-y-2">
				<Label>{i18n.t('snapshots.filesystemLabel')}</Label>
				{#if loading}
					<p class="text-xs text-muted-foreground">{i18n.t('snapshots.loading')}</p>
				{:else if filesystems.length === 0}
					<p class="text-xs text-muted-foreground">{i18n.t('snapshots.noFilesystems')}</p>
				{:else}
					<div class="flex flex-wrap gap-2">
						{#each filesystems as entry (entry.name)}
							<Button
								size="sm"
								variant={entry.name === filesystem ? 'default' : 'outline'}
								onclick={() => void chooseFilesystem(entry.name)}
							>
								{entry.name}
							</Button>
						{/each}
					</div>
				{/if}
			</div>

			<div class="space-y-2">
				<Label>{i18n.t('snapshots.snapshotLabel')}</Label>
				{#if !filesystem}
					<p class="text-xs text-muted-foreground">{i18n.t('snapshots.pickFilesystemHint')}</p>
				{:else if snapshotsLoading}
					<p class="text-xs text-muted-foreground">{i18n.t('snapshots.loadingSnapshots')}</p>
				{:else if snapshots.length === 0}
					<p class="text-xs text-muted-foreground">{i18n.t('snapshots.noSnapshots')}</p>
				{:else}
					<div class="flex flex-col gap-1">
						{#each snapshots as entry (`${entry.subvolume}@${entry.name}`)}
							{@const lock = lockFor(entry)}
							<Button
								size="sm"
								variant={snapshot?.name === entry.name && snapshot?.subvolume === entry.subvolume
									? 'default'
									: 'ghost-border'}
								class="justify-start"
								onclick={() => void chooseSnapshot(entry)}
							>
								<span class="font-mono">{entry.subvolume}@{entry.name}</span>
								<span class="ml-2 text-xs text-muted-foreground">
									{entry.created_at
										? i18n.t('snapshots.createdAt', {
												date: formatDateTime(entry.created_at * 1000)
											})
										: entry.path}
								</span>
								{#if lock?.active}
									<Badge class="ml-2 bg-info/15 text-info-foreground">
										<Lock class="mr-1 h-3 w-3" aria-hidden="true" />
										{i18n.t('snapshots.lockedUntil', {
											when: formatDateTime(lock.locked_until * 1000)
										})}
									</Badge>
								{/if}
							</Button>
						{/each}
					</div>
				{/if}
			</div>
		</CardContent>
	</Card>

	<Card>
		<CardContent class="space-y-4 pt-6" aria-busy={policiesLoading}>
			<div class="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
				<div>
					<h2 class="flex items-center gap-2 text-lg font-semibold">
						<ShieldCheck class="h-5 w-5" aria-hidden="true" />
						{i18n.t('snapshots.policy.title')}
					</h2>
					<p class="mt-1 text-xs text-muted-foreground">{i18n.t('snapshots.policy.subtitle')}</p>
				</div>
				<div class="flex shrink-0 flex-wrap items-center gap-2">
					{#if policiesLoading}
						<RefreshCw class="h-4 w-4 animate-spin" aria-hidden="true" />
						<span class="sr-only">{i18n.t('snapshots.policy.loading')}</span>
					{/if}
					<Button
						size="sm"
						variant="outline"
						disabled={!filesystem || policiesLoading}
						onclick={() => void loadPolicies()}
					>
						<RefreshCw class="h-4 w-4" aria-hidden="true" />
						{i18n.t('snapshots.policy.refresh')}
					</Button>
					<Button size="sm" disabled={!canMutate || !filesystem} onclick={openNewPolicy}>
						<Plus class="h-4 w-4" aria-hidden="true" />
						{i18n.t('snapshots.policy.newPolicy')}
					</Button>
				</div>
			</div>

			{#if policyError}
				<p class="text-sm text-muted-foreground" role="alert">
					{i18n.t('snapshots.policy.loadError', { error: policyError ?? '' })}
				</p>
			{/if}

			{#if role && !canMutate}
				<p class="text-xs text-muted-foreground">{i18n.t('snapshots.policy.denied')}</p>
			{/if}

			{#if !filesystem}
				<p class="text-xs text-muted-foreground">{i18n.t('snapshots.pickFilesystemHint')}</p>
			{:else if !policiesLoaded}
				<p class="text-xs text-muted-foreground">{i18n.t('snapshots.policy.loading')}</p>
			{:else if orderedPolicies.length === 0}
				<p class="text-xs text-muted-foreground">{i18n.t('snapshots.policy.empty')}</p>
			{:else}
				<ul class="space-y-3">
					{#each orderedPolicies as policy (policyKey(policy))}
						<li class="rounded-md border border-border p-3">
							<div class="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
								<div class="min-w-0 space-y-1">
									<div class="truncate font-mono text-sm" title={policyKey(policy)}>
										{policyKey(policy)}
									</div>
									<div class="text-xs text-muted-foreground">{ruleSummary(policy, t)}</div>
									<div class="text-xs text-muted-foreground">
										{lastApplyText(policy, t, dateText)}
									</div>
								</div>
								<div class="flex shrink-0 flex-wrap items-center gap-2">
									<Badge variant={policy.enabled ? 'default' : 'outline'}>
										{i18n.t(policy.enabled ? 'snapshots.policy.enabled' : 'snapshots.policy.paused')}
									</Badge>
									{#if canMutate}
										<Button
											size="sm"
											variant="outline"
											disabled={busyPolicy === policyKey(policy)}
											onclick={() => void previewPolicy(policy)}
										>
											<Eye class="h-4 w-4" aria-hidden="true" />
											{i18n.t('snapshots.policy.preview')}
										</Button>
										<Button
											size="sm"
											variant="secondary"
											disabled={busyPolicy === policyKey(policy)}
											onclick={() => void applyPolicy(policy)}
										>
											<ShieldCheck class="h-4 w-4" aria-hidden="true" />
											{busyPolicy === policyKey(policy)
												? i18n.t('snapshots.policy.applying')
												: i18n.t('snapshots.policy.apply')}
										</Button>
										<Button
											size="sm"
											variant="outline"
											disabled={busyPolicy === policyKey(policy)}
											onclick={() => openPolicyEditor(policy)}
										>
											<Pencil class="h-4 w-4" aria-hidden="true" />
											{i18n.t('snapshots.policy.edit')}
										</Button>
										<Button
											size="sm"
											variant="destructive"
											disabled={busyPolicy === policyKey(policy)}
											onclick={() => void deletePolicy(policy)}
										>
											<Trash2 class="h-4 w-4" aria-hidden="true" />
											{i18n.t('snapshots.policy.delete')}
										</Button>
									{/if}
								</div>
							</div>
						</li>
					{/each}
				</ul>
			{/if}
		</CardContent>
	</Card>

	{#if listing}
		<Card>
			<CardContent class="space-y-3 pt-6" aria-busy={listingLoading}>
				<div class="flex flex-wrap items-center gap-2 text-sm">
					<span class="font-medium">
						{i18n.t('snapshots.browseTitle', { snapshot: snapshotLabel(listing) })}
					</span>
					{#if listingLoading}
						<RefreshCw class="h-4 w-4 animate-spin" aria-hidden="true" />
					{/if}
				</div>

				<div class="flex flex-wrap items-center gap-1 font-mono text-xs">
					{#each trail as crumb, index (crumb.path)}
						{#if index > 0}
							<span class="text-muted-foreground">/</span>
						{/if}
						<Button
							size="xs"
							variant="ghost"
							onclick={() => void browse(crumb.path)}
							disabled={crumb.path === listing.path}
						>
							{crumb.name}
						</Button>
					{/each}
				</div>

				<div class="flex items-center gap-2">
					<Button
						size="xs"
						variant="outline"
						onclick={goUp}
						disabled={!listing.path || listingLoading}
					>
						<Undo2 size={12} class="mr-1" aria-hidden="true" />
						{i18n.t('snapshots.up')}
					</Button>
					{#if listing.truncated}
						<span class="text-xs text-muted-foreground">{i18n.t('snapshots.truncated')}</span>
					{/if}
				</div>

				<div class="max-h-96 overflow-y-auto rounded-md border border-border">
					{#if rows.length === 0}
						<p class="p-3 text-sm text-muted-foreground">{i18n.t('snapshots.emptyFolder')}</p>
					{:else}
						<ul>
							{#each rows as row (row.path)}
								<li>
									<Button
										variant="ghost"
										class="w-full justify-start rounded-none {selected?.path === row.path
											? 'bg-muted'
											: ''}"
										aria-label={row.is_dir
											? i18n.t('snapshots.openFolder', { name: row.name })
											: i18n.t('snapshots.selectEntry', { name: row.name })}
										onclick={() => activate(row)}
									>
										{#if row.is_dir}
											<FolderOpen size={14} class="shrink-0" aria-hidden="true" />
										{:else}
											<History size={14} class="shrink-0 text-muted-foreground" aria-hidden="true" />
										{/if}
										<span class="truncate font-mono text-xs">{row.name}</span>
										<span class="ml-auto shrink-0 pl-3 text-xs text-muted-foreground">
											{entryDetail(row, bytes, dateText)}
										</span>
									</Button>
								</li>
							{/each}
						</ul>
					{/if}
				</div>
			</CardContent>
		</Card>
	{/if}

	<Card>
		<CardContent class="space-y-4 pt-6">
			<div class="flex items-center gap-2">
				<RotateCcw class="h-4 w-4" aria-hidden="true" />
				<h2 class="text-lg font-semibold">{i18n.t('snapshots.restoreTitle')}</h2>
			</div>

			<div class="space-y-2">
				<Label>{i18n.t('snapshots.sourceLabel')}</Label>
				{#if selected}
					<p class="font-mono text-xs">
						{snapshotLabel({ snapshot: snapshot?.name ?? '', subvolume: snapshot?.subvolume })}
						/{selected.path}
					</p>
				{:else}
					<p class="text-xs text-muted-foreground">{i18n.t('snapshots.needSelection')}</p>
				{/if}
			</div>

			<div class="space-y-2">
				<Label for="snapshot-destination">{i18n.t('snapshots.destinationLabel')}</Label>
				<div class="flex flex-col gap-2 sm:flex-row">
					<Input
						id="snapshot-destination"
						bind:value={destination}
						disabled={!canMutate || submitting}
						placeholder={i18n.t('snapshots.destinationPlaceholder')}
						autocomplete="off"
						spellcheck="false"
						class="font-mono"
					/>
					<Button
						variant="outline"
						disabled={!canMutate || submitting}
						onclick={() => {
							pickerOpen = true;
						}}
					>
						<FolderOpen class="h-4 w-4" aria-hidden="true" />
						{i18n.t('snapshots.browseDestination')}
					</Button>
				</div>
				<p class="text-xs text-muted-foreground">{i18n.t('snapshots.destinationHint')}</p>
				{#if destinationPath}
					<p class="font-mono text-xs">{destinationPath}</p>
				{/if}
			</div>

			<div class="space-y-2">
				<div
					class="flex flex-wrap items-center gap-2"
					role="group"
					aria-label={i18n.t('snapshots.overwriteLegend')}
				>
					<Button
						size="sm"
						variant={overwrite ? 'outline' : 'default'}
						disabled={!canMutate || submitting}
						onclick={() => {
							overwrite = false;
						}}
					>
						{i18n.t('snapshots.overwriteKeep')}
					</Button>
					<Button
						size="sm"
						variant={overwrite ? 'default' : 'outline'}
						disabled={!canMutate || submitting}
						onclick={() => {
							overwrite = true;
						}}
					>
						{i18n.t('snapshots.overwriteReplace')}
					</Button>
				</div>
				<p class="text-xs text-muted-foreground">{i18n.t('snapshots.overwriteHint')}</p>
			</div>

			<div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
				<p class="text-xs text-muted-foreground">{i18n.t('snapshots.howItWorks')}</p>
				<div class="flex items-center gap-2">
					{#if role && !canMutate}
						<span class="text-xs text-muted-foreground">{i18n.t('snapshots.restoreDenied')}</span>
					{:else if selected && !destinationPath}
						<span class="text-xs text-muted-foreground">{i18n.t('snapshots.needDestination')}</span>
					{/if}
					<Button disabled={!canRestore} onclick={restore}>
						<RotateCcw class="h-4 w-4" aria-hidden="true" />
						{submitting ? i18n.t('snapshots.restoring') : i18n.t('snapshots.restore')}
					</Button>
				</div>
			</div>
		</CardContent>
	</Card>

	<Card>
		<CardContent class="space-y-3 pt-6">
			<h2 class="text-lg font-semibold">{i18n.t('snapshots.jobsTitle')}</h2>
			{#if !jobsLoaded}
				<p class="text-xs text-muted-foreground">{i18n.t('snapshots.loading')}</p>
			{:else if orderedJobs.length === 0}
				<p class="text-xs text-muted-foreground">{i18n.t('snapshots.jobsEmpty')}</p>
			{:else}
				<ul class="space-y-3">
					{#each orderedJobs as job (job.id)}
						<li class="space-y-2">
							<div class="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
								<div class="min-w-0 space-y-1">
									<div class="truncate font-mono text-xs" title={job.target}>{job.target}</div>
								</div>
								<Badge variant={restoreBadgeVariant(job.state)}>
									{i18n.t(restoreStateLabelKey(job.state))}
								</Badge>
							</div>
							{#if job.state === 'running' || job.state === 'succeeded'}
								<ProgressBar
									value={restorePercent(job)}
									label={i18n.t('snapshots.progressLabel', { name: leafName(job.target) })}
									valueText={restoreProgressText(job, t, bytes)}
								/>
								<div class="text-xs text-muted-foreground">{restoreProgressText(job, t, bytes)}</div>
							{/if}
							{#if job.error}
								<p class="text-xs text-destructive-foreground" role="status">{job.error}</p>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
		</CardContent>
	</Card>

	<Dialog.Root
		open={policyDraft !== null}
		onOpenChange={(open) => {
			if (!open) closePolicyEditor();
		}}
	>
		<Dialog.Content class="flex max-h-[88dvh] w-[94vw] max-w-lg flex-col gap-0 bg-card p-0">
			<Dialog.Header class="border-b border-border px-4 py-3 pr-12">
				<Dialog.Title class="text-sm">
					{editingPolicy
						? i18n.t('snapshots.policy.editTitle', { name: policyKey(editingPolicy) })
						: i18n.t('snapshots.policy.createTitle')}
				</Dialog.Title>
			</Dialog.Header>
			{#if policyDraft}
				<div class="min-h-0 flex-1 space-y-4 overflow-auto p-4">
					<div class="space-y-2">
						<Label for="policy-filesystem">{i18n.t('snapshots.policy.filesystemLabel')}</Label>
						<Input
							id="policy-filesystem"
							bind:value={policyDraft.filesystem}
							placeholder={i18n.t('snapshots.policy.filesystemPlaceholder')}
							autocomplete="off"
							spellcheck="false"
							class="font-mono"
							disabled={!canMutate || savingPolicy || editingPolicy !== null}
						/>
					</div>
					<div class="space-y-2">
						<Label for="policy-subvolume">{i18n.t('snapshots.policy.subvolumeLabel')}</Label>
						<Input
							id="policy-subvolume"
							bind:value={policyDraft.subvolume}
							placeholder={i18n.t('snapshots.policy.subvolumePlaceholder')}
							autocomplete="off"
							spellcheck="false"
							class="font-mono"
							disabled={!canMutate || savingPolicy || editingPolicy !== null}
						/>
					</div>
					<div class="grid grid-cols-2 gap-3">
						<div class="space-y-2">
							<Label for="policy-keep-last">{i18n.t('snapshots.policy.keepLastLabel')}</Label>
							<Input
								id="policy-keep-last"
								type="number"
								min="0"
								max="1000"
								bind:value={policyDraft.keepLast}
								disabled={!canMutate || savingPolicy}
							/>
						</div>
						<div class="space-y-2">
							<Label for="policy-keep-daily">{i18n.t('snapshots.policy.keepDailyLabel')}</Label>
							<Input
								id="policy-keep-daily"
								type="number"
								min="0"
								max="1000"
								bind:value={policyDraft.keepDaily}
								disabled={!canMutate || savingPolicy}
							/>
						</div>
						<div class="space-y-2">
							<Label for="policy-keep-weekly">{i18n.t('snapshots.policy.keepWeeklyLabel')}</Label>
							<Input
								id="policy-keep-weekly"
								type="number"
								min="0"
								max="1000"
								bind:value={policyDraft.keepWeekly}
								disabled={!canMutate || savingPolicy}
							/>
						</div>
						<div class="space-y-2">
							<Label for="policy-keep-monthly">{i18n.t('snapshots.policy.keepMonthlyLabel')}</Label>
							<Input
								id="policy-keep-monthly"
								type="number"
								min="0"
								max="1000"
								bind:value={policyDraft.keepMonthly}
								disabled={!canMutate || savingPolicy}
							/>
						</div>
					</div>
					<p class="text-xs text-muted-foreground">{i18n.t('snapshots.policy.keepLastHint')}</p>
					<p class="text-xs text-muted-foreground">{i18n.t('snapshots.policy.bucketHint')}</p>

					<div class="space-y-2">
						<span class="text-sm font-medium">{i18n.t('snapshots.policy.enabledLabel')}</span>
						<div class="flex flex-wrap items-center gap-2">
							<Button
								size="sm"
								variant={policyDraft.enabled ? 'default' : 'outline'}
								disabled={!canMutate || savingPolicy}
								onclick={() => {
									if (policyDraft) policyDraft.enabled = true;
								}}
							>
								{i18n.t('snapshots.policy.enabled')}
							</Button>
							<Button
								size="sm"
								variant={policyDraft.enabled ? 'outline' : 'default'}
								disabled={!canMutate || savingPolicy}
								onclick={() => {
									if (policyDraft) policyDraft.enabled = false;
								}}
							>
								{i18n.t('snapshots.policy.paused')}
							</Button>
						</div>
						<p class="text-xs text-muted-foreground">{i18n.t('snapshots.policy.enabledHint')}</p>
					</div>

					{#if policyDraftDirty}
						<p class="text-xs text-muted-foreground">{i18n.t('snapshots.policy.dirtyHint')}</p>
					{/if}
					{#if policyDraftProblem}
						<p class="text-sm text-destructive-foreground" role="alert">{policyDraftProblem}</p>
					{/if}
				</div>
			{/if}
			<Dialog.Footer class="flex items-center justify-end gap-2 border-t border-border px-4 py-3">
				<Button variant="ghost" disabled={savingPolicy} onclick={closePolicyEditor}>
					{i18n.t('snapshots.policy.cancel')}
				</Button>
				<Button
					disabled={!canMutate || savingPolicy || !!policyDraftProblemKey}
					onclick={() => void savePolicy()}
				>
					{savingPolicy
						? i18n.t('snapshots.policy.saving')
						: i18n.t(editingPolicy ? 'snapshots.policy.save' : 'snapshots.policy.create')}
				</Button>
			</Dialog.Footer>
		</Dialog.Content>
	</Dialog.Root>

	<Dialog.Root
		open={plan !== null}
		onOpenChange={(open) => {
			if (!open) {
				plan = null;
				planPolicy = null;
			}
		}}
	>
		<Dialog.Content class="flex max-h-[88dvh] w-[94vw] max-w-2xl flex-col gap-0 bg-card p-0">
			<Dialog.Header class="border-b border-border px-4 py-3 pr-12">
				<Dialog.Title class="text-sm">
					{i18n.t('snapshots.policy.previewTitle')}
				</Dialog.Title>
			</Dialog.Header>
			{#if plan && planCountsView}
				<div class="min-h-0 flex-1 space-y-4 overflow-auto p-4">
					<div class="flex flex-wrap items-center gap-2 text-xs">
						<span class="font-mono">{policyKey(plan)}</span>
						<Badge variant={plan.enabled ? 'default' : 'outline'}>
							{i18n.t(plan.enabled ? 'snapshots.policy.enabled' : 'snapshots.policy.paused')}
						</Badge>
						<span class="text-muted-foreground">
							{i18n.t('snapshots.policy.previewSummary', {
								keep: planCountsView.kept,
								remove: planCountsView.delete,
								unmanaged: planCountsView.unmanaged
							})}
						</span>
					</div>

					{#if plan.protected_newest}
						<p class="text-xs text-muted-foreground">
							{i18n.t('snapshots.policy.protectedNewest', { name: plan.protected_newest })}
						</p>
					{/if}

					<div class="space-y-2">
						<h3 class="text-sm font-medium">{i18n.t('snapshots.policy.keepHeading')}</h3>
						<ul class="max-h-48 space-y-1 overflow-y-auto">
							{#each plan.kept as entry (entry.name)}
								<li class="flex flex-wrap items-baseline gap-2 text-xs">
									<span class="truncate font-mono">{entry.name}</span>
									<span class="text-muted-foreground">{entryWhen(entry, dateText)}</span>
									<span class="text-muted-foreground">{entryReasons(entry, t)}</span>
								</li>
							{/each}
						</ul>
					</div>

					<div class="space-y-2">
						<h3 class="text-sm font-medium">{i18n.t('snapshots.policy.deleteHeading')}</h3>
						{#if plan.delete.length === 0}
							<p class="text-xs text-muted-foreground">{i18n.t('snapshots.policy.deleteEmpty')}</p>
						{:else}
							{#if planDeferred > 0}
								<p class="text-xs text-muted-foreground">
									{i18n.t('snapshots.policy.previewOneRun', {
										count: planOneRun,
										deferred: planDeferred,
										limit: MAX_DELETIONS_PER_RUN
									})}
								</p>
							{/if}
							<ul class="max-h-56 space-y-1 overflow-y-auto">
								{#each plan.delete as entry (entry.name)}
									<li class="flex flex-wrap items-baseline gap-2 text-xs">
										<span class="truncate font-mono">{entry.name}</span>
										<span class="text-muted-foreground">{entryWhen(entry, dateText)}</span>
									</li>
								{/each}
							</ul>
						{/if}
					</div>

					{#if plan.unmanaged.length > 0}
						<div class="space-y-2">
							<h3 class="text-sm font-medium">
								{i18n.t('snapshots.policy.unmanagedHeading')}
							</h3>
							<p class="text-xs text-muted-foreground">{i18n.t('snapshots.policy.unmanagedHint')}</p>
							<ul class="max-h-32 space-y-1 overflow-y-auto">
								{#each plan.unmanaged as name (name)}
									<li class="truncate font-mono text-xs">{name}</li>
								{/each}
							</ul>
						</div>
					{/if}
				</div>
			{/if}
			<Dialog.Footer class="flex items-center justify-between gap-2 border-t border-border px-4 py-3">
				<Button
					variant="ghost"
					onclick={() => {
						plan = null;
						planPolicy = null;
					}}
				>
					{i18n.t('snapshots.policy.close')}
				</Button>
				<Button
					variant="destructive"
					disabled={!canMutate || !planPolicy || planEntries === 0}
					onclick={() => {
						if (planPolicy) void applyPolicy(planPolicy);
					}}
				>
					<ShieldCheck class="h-4 w-4" aria-hidden="true" />
					{i18n.t('snapshots.policy.apply')}
				</Button>
			</Dialog.Footer>
		</Dialog.Content>
	</Dialog.Root>

	<PathPicker
		open={pickerOpen}
		initialPath={destination}
		title={i18n.t('snapshots.pickFolderTitle')}
		onPick={(path) => {
			destination = path;
			pickerOpen = false;
		}}
		onClose={() => {
			pickerOpen = false;
		}}
	/>
</div>
