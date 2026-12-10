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
	import { FolderOpen, History, RefreshCw, RotateCcw, Undo2 } from '@lucide/svelte';
	import { getClient } from '$lib/client';
	import { withToast } from '$lib/toast.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { formatBytes, formatDate, formatDateTime } from '$lib/format';
	import { canMutatePage } from '$lib/permissions';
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
		await loadSnapshots();
	}

	async function loadSnapshots() {
		if (!filesystem) return;
		snapshotsLoading = true;
		try {
			const all = await client.call<Snapshot[]>('snapshot.list', { filesystem });
			// Newest first: the snapshot people want back is almost always the most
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
							</Button>
						{/each}
					</div>
				{/if}
			</div>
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
							<span class="text-muted-foreground/60">/</span>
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
								<p class="text-xs text-destructive" role="status">{job.error}</p>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
		</CardContent>
	</Card>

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
