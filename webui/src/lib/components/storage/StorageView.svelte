<script lang="ts">
	/**
	 * The Storage manager — ONE implementation, mounted two ways (DESKTOP.md
	 * R2.1-04, contracts C4/C8).
	 *
	 * It runs as the `/filesystems` route (through the thin adapter in
	 * `routes/filesystems/+page.svelte`, which passes `initialTab` read from
	 * `page.url`) and inside a desktop window (which provides an
	 * `AppHostContext` through `setContext`). Nothing here distinguishes the two
	 * beyond that: the pool cards, the topology view, the per-disk drawer, the
	 * create/expand wizards, the diagnostics tab and every destructive
	 * confirmation are the same code in both modes.
	 *
	 * Three rules make a windowed copy safe, and all three are visible below:
	 *
	 *  1. **No URL reads.** The old page read `window.location.hash` for its tab
	 *     and `window.location.search` for `?create`. Both belong to the browser
	 *     TAB, not to a window, so they now arrive as mount-time inputs
	 *     (`initialTab`, `createOnRequest`) — filled by the route adapter, and by
	 *     the frozen `AppInitial` in window mode.
	 *  2. **Nothing is module-level.** "Which tab, which disk detail" live in
	 *     `$lib/storage-view-state.ts`, built per mount — never a singleton, or
	 *     two windows would share one drawer.
	 *  3. **C8: polling only while `active && !document.hidden`.** Every interval
	 *     below asks `polling()` before it does any work, an `$effect` clears them
	 *     the moment the window stops being active, and `onDestroy` clears them
	 *     plus the event subscription (minimizing unmounts the view, so a
	 *     minimized window keeps nothing alive).
	 *
	 * The risk previews for destructive actions are built by pure functions in
	 * `$lib/storage-view-state.ts` and confirmed through the shared typed-name
	 * dialog (`confirmDangerous`). The dialog is NOT the safety boundary: each
	 * RPC's engine-side guard is quoted in the report and asserted in the tests.
	 */
	import { onMount, onDestroy, getContext, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { getClient } from '$lib/client';
	import PageHeader from '$lib/components/ui/page-header.svelte';
	import {
		BCACHEFS_FS_OVERHEAD,
		estimateUsableBytes,
		formatBytes,
		formatFixed,
		formatNumber,
		formatPercent
	} from '$lib/format';
	import { withToast, success as toastSuccess, error as toastError, info as toastInfo } from '$lib/toast.svelte';
	import { buildInverse, runUndo, undoDispatcher } from '$lib/undo';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import {
		APP_HOST_CONTEXT,
		routeHost,
		type AppHostContext,
		type AppInitial
	} from '$lib/components/desktop/context';
	import {
		createStorageViewState,
		destroyRiskFacts,
		evacuateRiskFacts,
		forgetRiskFacts,
		formatRiskFacts,
		pollingAllowed,
		poolHealth,
		removeRiskFacts,
		riskMessage,
		smartForDevice,
		storageOverview,
		storageTabFromUrl,
		topologyRows,
		type RiskFacts,
		type StorageTab,
		type TopologyRow
	} from '$lib/storage-view-state';
	import * as Dialog from '$lib/components/ui/dialog';
	import PoolOverview from './PoolOverview.svelte';
	import DiskTopology from './DiskTopology.svelte';
	import DiskDrawer from './DiskDrawer.svelte';

	/**
	 * Mount-time inputs (C4). `initialTab`/`createOnRequest` are props as well as
	 * context fields for the same reason `FilesView` keeps both channels: a route
	 * adapter passes props, a desktop window provides context, and a mounted host
	 * is authoritative so a window never inherits the tab the browser happened to
	 * be on.
	 */
	let {
		host = undefined,
		initial = undefined,
		initialTab = undefined,
		createOnRequest = undefined
	}: {
		host?: AppHostContext;
		initial?: AppInitial;
		/** Route mode: the tab the adapter read from the URL. */
		initialTab?: StorageTab;
		/** Route mode: `?create` was present on arrival. */
		createOnRequest?: boolean;
	} = $props();

	// `getContext` returning undefined IS route mode — C4 freezes that as the only
	// flag, so there is not a second one.
	const contextHost = getContext<AppHostContext | undefined>(APP_HOST_CONTEXT);
	const mountedHost = untrack(() => host ?? contextHost);
	const baseHost: AppHostContext = mountedHost ?? routeHost({ initial: untrack(() => initial) ?? {} });
	/** C8 first half: route mode is always active. */
	const active = $derived(baseHost.active);

	/**
	 * The per-instance state of this surface.
	 *
	 * A mounted HOST wins: its `initial` is the frozen `AppInitial`, which has no
	 * tab key, so a window starts on Manage and a route starts on whatever the
	 * adapter read from the URL. Ignoring the adapter's props in window mode is
	 * the C4 rule — the URL belongs to the browser tab, and falling back to it
	 * would open a window on whichever tab the user happened to be viewing.
	 */
	let view = $state(
		createStorageViewState({
			tab: untrack(() => (mountedHost ? 'manage' : (initialTab ?? 'manage'))),
			wizardOpen: untrack(() => (mountedHost ? false : createOnRequest === true))
		})
	);
	/** `pageTab` kept as the name the markup below already uses. */
	const pageTab = $derived(view.tab);
	function setTab(next: StorageTab): void {
		view.tab = next;
	}

	/**
	 * A per-instance id prefix for every `<label for>` / `id` pair.
	 *
	 * The page used fixed ids (`fs-name`, `replicas`, …). Those are fine for one
	 * mount and wrong for two: the second mount makes every `for=` point at the
	 * first window's field. `$props.id()` is unique per instance.
	 */
	const instanceId = $props.id();
	function sid(name: string): string {
		return `${instanceId}-${name}`;
	}

	import { confirm } from '$lib/confirm.svelte';
	import { confirmDangerous } from '$lib/confirm-dangerous.svelte';
	import { unlockFs } from '$lib/unlock-fs.svelte';
	import { summarizeDependents } from '$lib/fs-dependents';
	import { diskTier, tierCapabilities } from '$lib/disk-tiers';
	import { canMutatePage, mutationDeniedReason } from '$lib/permissions';
	import type { Filesystem, UnavailableFilesystem, FilesystemDevice, BlockDevice, DiskPreparation, DeviceState, ScrubStatus, FsckStatus, ReconcileStatus, TieringProfile, TieringProfileId, FsDependents, TpmBindStatus, DiskHealth, Job } from '$lib/types';
	import { Button } from '$lib/components/ui/button';
	import SortTh from '$lib/components/SortTh.svelte';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { Badge } from '$lib/components/ui/badge';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { RefreshCw, Pencil } from '@lucide/svelte';

	let filesystems: Filesystem[] = $state([]);
	let unavailableFilesystems: UnavailableFilesystem[] = $state([]);
	let devices: BlockDevice[] = $state([]);
	/** SMART health per disk (system.disks), joined by path to give an
	 * add-device candidate its health summary before it joins an fs. */
	let diskHealth: DiskHealth[] = $state([]);
	let tpmStatus: Record<string, TpmBindStatus> = $state({});
	/** Per-FS scrub state populated by `refresh()` alongside fs.list, and
	 * re-polled while any scrub is running. Drives the inline chip +
	 * Scrub button on every FS row in the Manage view (not just the
	 * expanded one — the existing `scrubStatus` singleton only loaded
	 * when an FS was expanded, which is why operators couldn't see
	 * "last scrubbed N days ago" at a glance). */
	let scrubStatuses: Record<string, ScrubStatus> = $state({});
	/** Device removal jobs per filesystem, oldest first (#1032). */
	let removals: Record<string, Job[]> = $state({});
	let dismissedRemovals = $state<Record<string, true>>({});
	/** Interval handle for the running-scrub poller. Lazily started
	 * when any FS reports `running`, cleared when none do. 5s cadence
	 * is plenty — `bcachefs scrub` on a multi-TB pool runs for
	 * hours, sub-second progress updates aren't useful. */
	let scrubPoll: ReturnType<typeof setInterval> | null = null;
	// Host-level TPM availability — same value across every FS on
	// this box. Cached at refresh time so the create-wizard's "Bind
	// to TPM" checkbox can be conditionally shown even before the
	// first encrypted FS exists. Falls back to `false` until the
	// first probe completes.
	let hostTpmAvailable = $state(false);
	// Role gate (see lib/permissions.ts). Every fs.* method this page calls is
	// MethodRole::Admin on the server, so a ReadOnly session used to see the full
	// Create / Destroy / Evacuate / Remove / Scrub toolbar and only discover the
	// truth from a toast after clicking.
	let fsRole = $state<string | null>(null);
	let fsScoped = $state(false);
	const canMutate = $derived(canMutatePage(fsRole, 'filesystems', fsScoped));
	const mutateReason = $derived(
		mutationDeniedReason(fsRole, 'filesystems', fsScoped) ?? undefined
	);

	// Every mutation on this page is admin-only server-side; refuse here so the
	// UI cannot invite an action the engine will reject.
	function deniedByRole(): boolean {
		if (canMutate) return false;
		toastError(mutateReason ?? i18n.t('filesystems.cannotChange'));
		return true;
		}
	// 0=hidden, 1=name+devices, 2=profile, 3=review. The step itself is component
	// state (it describes a half-finished form, not the surface's address), but
	// `view.wizardOpen` records that this instance was opened FOR a create, which
	// is what the route adapter's `?create` deep link sets.
	let wizardStep: 0 | 1 | 2 | 3 = $state(view.wizardOpen ? 1 : 0);
	let loading = $state(true);
	/** Last fs.list failure, shown instead of the empty state; cleared on success. */
	let fsListError = $state<string | null>(null);
	let fsListRetry: ReturnType<typeof setTimeout> | null = null;
	let destroyed = false;
	let creating = $state(false);

	// Wizard state
	let newName = $state('first');
	let selectedPaths: string[] = $state([]);
	let wizardProfile: TieringProfileId = $state('single');
	let replicas = $state(1);
	let compression = $state('');
	let compressionLevel = $state('');
	let showPartitions = $state(false);
	let erasureCode = $state(false);
	let versionUpgrade = $state('');
	let encryption = $state(false);
	let passphrase = $state('');
	let passphraseConfirm = $state('');
	let storeKey = $state(true);
	let bindToTpm = $state(false);
	let dataChecksum = $state('');
	let metadataChecksum = $state('');
	let bucketSize = $state('');
	let encodedExtentMax = $state('');
	let degraded = $state(false);
	let verbose = $state(false);
	let mountFsck = $state(false);
	let journalFlushDisabled = $state(false);
	let journalFlushDelay = $state('');

	// Manual tiering state
	let manualLabels: Record<string, string> = $state({});
	let manualFgTarget = $state('');
	let manualMetaTarget = $state('');
	let manualBgTarget = $state('');
	let manualPromoteTarget = $state('');

	let expandedFs: string | null = $state(null);
	let editOptionsFs: string | null = $state(null);
	let editCompression = $state('');
	let editCompressionLevel = $state('');
	let editBgCompression = $state('');
	let editBgCompressionLevel = $state('');
	// bcachefs tiering targets (#434) — each points at a device label.
	let editForegroundTarget = $state('');
	let editBackgroundTarget = $state('');
	let editMetadataTarget = $state('');
	let editPromoteTarget = $state('');
	let addDeviceFs: string | null = $state(null);
	let addDevicePath = $state('');
	let addDeviceLabel = $state('');
	let addDeviceDurability = $state('1');
	let showAddPartitions = $state(false);
	let editErasureCode = $state(false);
	let editDataChecksum = $state('');
	let editMetadataChecksum = $state('');
	let editVersionUpgrade = $state('');
	let editDataReplicas = $state(1);
	let editMetadataReplicas = $state(1);
	let editMoveIos = $state(32);
	let editMoveBytes = $state('');
	let editDegraded = $state(false);
	let editVerbose = $state(false);
	let editFsck = $state(false);
	let editJournalFlushDisabled = $state(false);
	let editJournalFlushDelay = $state('');

	let showCreateAdvanced = $state(false);
	let showCreateCommands = $state(false);
	let showEditAdvanced = $state(false);

	// Inline label editing: key is "fsName|devicePath"
	let editingLabel: string | null = $state(null);
	let editLabelValue = $state('');

	async function saveDeviceLabel(fsName: string, devicePath: string) {
		const key = `${fsName}|${devicePath}`;
		if (editingLabel !== key) return;
		editingLabel = null;
		const label = editLabelValue.trim();
		await withToast(
			() => client.call('fs.device.set_label', { filesystem: fsName, device: devicePath, label }),
			i18n.t('filesystems.labelUpdated', { path: devicePath })
		);
		await refresh();
	}

	function startEditLabel(fsName: string, dev: FilesystemDevice) {
		editingLabel = `${fsName}|${dev.path}`;
		editLabelValue = dev.label ?? '';
	}

	let healthFs: string | null = $state(null);
	let scrubStatus: ScrubStatus | null = $state(null);
	let reconcileStatus: ReconcileStatus | null = $state(null);
	let healthLoading = $state(false);

	const client = getClient();

	function handleEvent(_: string, params: unknown) {
		const p = params as { collection?: string };
		if (p?.collection === 'filesystem') refresh();
	}

	let evacuationPoll: ReturnType<typeof setInterval> | null = null;

	/**
	 * C8: the polling gate. `active` comes from the host context (topmost, not
	 * minimized; always true in route mode) and `documentHidden` tracks the
	 * browser tab. `pollingAllowed()` in `$lib/storage-view-state.ts` is the
	 * single predicate, unit-tested, so a third poller cannot invent a fourth
	 * rule.
	 */
	let documentHidden = $state(typeof document === 'undefined' ? false : document.hidden);
	function onVisibilityChange(): void {
		documentHidden = document.hidden;
	}
	function polling(): boolean {
		return pollingAllowed(active, documentHidden) && !destroyed;
	}

	/** Stop every high-frequency poller. Called when this surface goes inactive. */
	function stopPollers(): void {
		if (scrubPoll) { clearInterval(scrubPoll); scrubPoll = null; }
		if (fsckPoll) { clearInterval(fsckPoll); fsckPoll = null; }
		if (evacuationPoll) { clearInterval(evacuationPoll); evacuationPoll = null; }
	}

	/**
	 * Reconcile the pollers with the gate every time either half changes.
	 *
	 * `active` flips when another window is raised, `documentHidden` when the tab
	 * is backgrounded. When polling stops being allowed the timers are CLEARED
	 * (not merely skipped), so a window that is no longer topmost does not hold a
	 * ticker; when it is allowed again each poller restarts only if it has
	 * something to watch.
	 */
	$effect(() => {
		if (polling()) {
			updateScrubPolling();
			updateFsckPolling();
			if (filesystems.some((fs) => fs.devices.some((device) => device.state === 'evacuating'))) {
				startEvacuationPolling();
			}
		} else {
			stopPollers();
		}
	});

	function updateScrubPolling() {
		const anyRunning = Object.values(scrubStatuses).some((s) => s.running);
		if (anyRunning && !scrubPoll && polling()) {
			// 2s while a scrub is in flight so the streamed percent
			// feels live without hammering the engine. The
			// scrub_status RPC is cheap (in-memory hashmap lookup +
			// one pgrep per call); the prior 5s cadence was too slow
			// to make the new percent-chip feel responsive.
			scrubPoll = setInterval(async () => {
				if (!polling()) return;
				const updates = await Promise.all(
					filesystems
						.filter((fs) => scrubStatuses[fs.name]?.running)
						.map(async (fs) => {
							try {
								const s = await client.call<ScrubStatus>('fs.scrub.status', { name: fs.name });
								return [fs.name, s] as const;
							} catch { return null; }
						})
				);
				const next = { ...scrubStatuses };
				for (const r of updates) if (r) next[r[0]] = r[1];
				scrubStatuses = next;
				updateScrubPolling();
			}, 2000);
		} else if (!anyRunning && scrubPoll) {
			clearInterval(scrubPoll);
			scrubPoll = null;
		}
	}

	async function startScrubInline(fsName: string) {
		await withToast(
			() => client.call('fs.scrub.start', { name: fsName }),
			i18n.t('filesystems.scrubStarted', { name: fsName })
		);
		try {
			const s = await client.call<ScrubStatus>('fs.scrub.status', { name: fsName });
			scrubStatuses = { ...scrubStatuses, [fsName]: s };
		} catch { /* poll will catch up */ }
		updateScrubPolling();
	}

	/** Render the scrub state as a short human chip suitable for the
	 * row's descriptor line. Designed for the typical case (last run
	 * was minutes / hours / days ago) — avoids exact timestamps which
	 * are noisy at a glance. Operators wanting precision can click
	 * through to the Diagnostics tab. */
	function scrubChip(s: ScrubStatus | undefined): { label: string; cls: string; title: string } {
		if (!s) return { label: i18n.t('filesystems.scrubChipNone'), cls: 'text-muted-foreground', title: i18n.t('filesystems.scrubChipNoData') };
		if (s.running) {
			if (s.cancel_requested) {
				return { label: i18n.t('filesystems.scrubCancelling'), cls: 'text-warning-foreground', title: i18n.t('filesystems.scrubCancelRequested') };
			}
			// Prefer the parsed bcachefs percent when we have one;
			// fall back to elapsed time so a tools build that doesn't
			// print percent (or hasn't yet) still shows motion.
			const since = s.started_at ? humanAgo(s.started_at) : i18n.t('filesystems.now');
			const label =
				s.progress_percent != null
					? i18n.t('filesystems.scrubbingProgress', {
							pct: formatFixed(s.progress_percent, s.progress_percent >= 10 ? 0 : 1),
							since
						})
					: i18n.t('filesystems.scrubbingSince', { since });
			return { label, cls: 'text-info-foreground', title: i18n.t('filesystems.scrubInProgress') };
		}
		if (!s.last_run_at) {
			return { label: i18n.t('filesystems.neverScrubbed'), cls: 'text-muted-foreground', title: i18n.t('filesystems.neverScrubbedTitle') };
		}
		const ago = humanAgo(s.last_run_at);
		const outcome = s.last_outcome ?? 'ok';
		const errorKind = s.last_error_kind;
		const dur = s.last_duration_secs ? humanDuration(s.last_duration_secs) : '';
		const cls =
			outcome === 'ok' ? 'text-success-foreground' :
			outcome === 'errors' && errorKind !== 'uncorrected' ? 'text-warning-foreground' :
			outcome === 'cancelled' ? 'text-muted-foreground' :
			'text-destructive-foreground';
		const label =
			outcome === 'ok'
				? i18n.t('filesystems.scrubbedOk', { ago })
				: outcome === 'errors' && errorKind === 'corrected'
					? i18n.t('filesystems.scrubbedCorrected', { ago })
					: outcome === 'errors' && errorKind === 'uncorrected'
						? i18n.t('filesystems.scrubbedUncorrected', { ago })
						: outcome === 'errors'
							? i18n.t('filesystems.scrubbedErrors', { ago })
							: outcome === 'failed' && errorKind === 'corrected'
								? i18n.t('filesystems.scrubFailedCorrected', { ago })
								: outcome === 'failed' && errorKind === 'uncorrected'
									? i18n.t('filesystems.scrubFailedUncorrected', { ago })
									: outcome === 'cancelled'
										? i18n.t('filesystems.scrubCancelled', { ago })
										: i18n.t('filesystems.scrubFailed', { ago });
		return {
			label,
			cls,
			title: `${dur ? `${i18n.t('filesystems.scrubTook', { dur })} ` : ''}${i18n.t('filesystems.scrubClickDiagnostics')}`
		};
	}

	function humanAgo(unixSecs: number): string {
		const delta = Math.max(0, Math.floor(Date.now() / 1000) - unixSecs);
		if (delta < 60) return i18n.t('filesystems.agoSeconds', { n: delta });
		if (delta < 3600) return i18n.t('filesystems.agoMinutes', { n: Math.floor(delta / 60) });
		if (delta < 86400) return i18n.t('filesystems.agoHours', { n: Math.floor(delta / 3600) });
		return i18n.t('filesystems.agoDays', { n: Math.floor(delta / 86400) });
	}

	function humanDuration(secs: number): string {
		if (secs < 60) return `${secs}s`;
		if (secs < 3600) return `${Math.floor(secs / 60)}m`;
		const h = Math.floor(secs / 3600);
		const m = Math.floor((secs % 3600) / 60);
		return m ? `${h}h${m}m` : `${h}h`;
	}

	// ── fsck (#440) — offline check, only valid while unmounted ──
	let fsckStatuses: Record<string, FsckStatus> = $state({});
	let fsckPoll: ReturnType<typeof setInterval> | null = null;
	// Which filesystem's fsck output `<pre>` is expanded.
	let fsckOutputShown = $state<string | null>(null);

	function updateFsckPolling() {
		const anyRunning = Object.values(fsckStatuses).some((s) => s.running);
		if (anyRunning && !fsckPoll && polling()) {
			fsckPoll = setInterval(async () => {
				if (!polling()) return;
				const updates = await Promise.all(
					filesystems
						.filter((fs) => fsckStatuses[fs.name]?.running)
						.map(async (fs) => {
							try {
								const s = await client.call<FsckStatus>('fs.fsck.status', { name: fs.name });
								return [fs.name, s] as const;
							} catch { return null; }
						})
				);
				const next = { ...fsckStatuses };
				for (const r of updates) if (r) next[r[0]] = r[1];
				fsckStatuses = next;
				updateFsckPolling();
			}, 2000);
		} else if (!anyRunning && fsckPoll) {
			clearInterval(fsckPoll);
			fsckPoll = null;
		}
	}

	async function startFsckInline(fsName: string, repair: boolean) {
		if (repair && !await confirm(
			i18n.t('filesystems.fsckRepairConfirm', { name: fsName }),
			i18n.t('filesystems.fsckRepairBody')
		)) return;
		const ok = await withToast(
			() => client.call('fs.fsck.start', { name: fsName, repair }),
			i18n.t(repair ? 'filesystems.fsckRepairStarted' : 'filesystems.fsckDryRunStarted', { name: fsName })
		);
		if (ok === undefined) return;
		fsckOutputShown = fsName;
		try {
			const s = await client.call<FsckStatus>('fs.fsck.status', { name: fsName });
			fsckStatuses = { ...fsckStatuses, [fsName]: s };
		} catch { /* poll will catch up */ }
		updateFsckPolling();
	}

	function fsckChip(s: FsckStatus | undefined): { label: string; cls: string } {
		if (!s || (!s.running && !s.last_run_at)) {
			return { label: i18n.t('filesystems.fsckNotChecked'), cls: 'text-muted-foreground' };
		}
		if (s.running) {
			const since = s.started_at ? humanAgo(s.started_at) : i18n.t('filesystems.now');
			const verb = s.repair ? i18n.t('filesystems.fsckRepairing') : i18n.t('filesystems.fsckChecking');
			const pct = s.progress_percent != null ? formatFixed(s.progress_percent, s.progress_percent >= 10 ? 0 : 1) : '';
			const label = s.progress_percent != null
				? i18n.t('filesystems.fsckProgress', { verb, pct, since })
				: i18n.t('filesystems.fsckProgressSince', { verb, since });
			return { label, cls: 'text-info-foreground' };
		}
		const ago = humanAgo(s.last_run_at!);
		const dur = s.last_duration_secs
			? i18n.t('filesystems.fsckInDuration', { dur: humanDuration(s.last_duration_secs) })
			: '';
		const kind = s.last_repair ? i18n.t('filesystems.fsckKindRepair') : i18n.t('filesystems.fsckKindCheck');
		const outcome = s.last_outcome ?? 'clean';
		if (outcome === 'clean') return { label: i18n.t('filesystems.fsckClean', { kind, ago, dur }), cls: 'text-success-foreground' };
		if (outcome === 'errors') return { label: i18n.t('filesystems.fsckErrors', { kind, ago, dur }), cls: 'text-warning-foreground' };
		return { label: i18n.t('filesystems.fsckFailed', { kind, ago }), cls: 'text-destructive-foreground' };
	}

	function startEvacuationPolling() {
		if (evacuationPoll || !polling()) return;
		evacuationPoll = setInterval(async () => {
			if (!polling()) return;
			await refresh();
			const hasEvacuating = filesystems.some(fs =>
				fs.devices.some(d => d.state === 'evacuating')
			);
			if (!hasEvacuating && evacuationPoll) {
				clearInterval(evacuationPoll);
				evacuationPoll = null;
			}
		}, 5000);
	}

	onMount(async () => {
		client.onEvent(handleEvent);
		// C8: the second half of the polling gate. A background TAB and a minimized
		// WINDOW are different states — minimizing unmounts this component (the
		// frame is gone), while an inactive tab stays mounted.
		documentHidden = document.hidden;
		document.addEventListener('visibilitychange', onVisibilityChange);
		// Fail closed: until auth.me answers, treat the session as unable to mutate.
		try {
			const identity = await client.call<{ role: string; scoped: boolean }>('auth.me');
			fsRole = identity.role;
			fsScoped = identity.scoped === true;
		} catch {
			fsRole = null;
		}
		try {
			const saved = localStorage.getItem('fsDeviceCols');
			if (saved) {
				const parsed = JSON.parse(saved);
				if (Array.isArray(parsed)) visibleDeviceCols = parsed.filter((c) => typeof c === 'string');
			}
		} catch { /* ignore malformed pref */ }
		await refresh();
		loading = false;
		// C4: the deep link is a mount-time INPUT (the adapter's `?create`), never a
		// URL read here — in window mode `window.location.search` belongs to the
		// browser tab and would open the wizard in the wrong window.
		if (view.wizardOpen) openWizard();
		if (filesystems.some(fs => fs.devices.some(d => d.state === 'evacuating'))) {
			startEvacuationPolling();
		}
	});

	onDestroy(() => {
		client.offEvent(handleEvent);
		if (typeof document !== 'undefined') {
			document.removeEventListener('visibilitychange', onVisibilityChange);
		}
		if (evacuationPoll) { clearInterval(evacuationPoll); evacuationPoll = null; }
		if (scrubPoll) { clearInterval(scrubPoll); scrubPoll = null; }
		if (fsckPoll) { clearInterval(fsckPoll); fsckPoll = null; }
		if (fsListRetry) { clearTimeout(fsListRetry); fsListRetry = null; }
		destroyed = true;
	});

	// A slow or failed fs.list must not read as "no filesystems": keep the
	// last known list, say why it is stale, and retry.
	async function loadFilesystems(): Promise<Filesystem[] | undefined> {
		try {
			const result = await client.call<Filesystem[]>('fs.list');
			fsListError = null;
			return result;
		} catch (e: unknown) {
			fsListError = e instanceof Error ? e.message : String((e as { message?: unknown })?.message ?? e);
			if (!fsListRetry && !destroyed) {
				fsListRetry = setTimeout(() => { fsListRetry = null; void refresh(); }, 10_000);
			}
			return undefined;
		}
	}

	// Single-flight: events, polls and actions all call refresh(); overlapping
	// runs under load multiplied identical RPCs (#1052). A call during a run
	// queues one rerun, and awaiting callers resolve after it.
	let refreshing: Promise<void> | null = null;
	let refreshAgain = false;
	function refresh(): Promise<void> {
		if (refreshing) {
			refreshAgain = true;
			return refreshing;
		}
		refreshing = (async () => {
			do {
				refreshAgain = false;
				await refreshOnce();
			} while (refreshAgain && !destroyed);
		})().finally(() => { refreshing = null; });
		return refreshing;
	}

	async function refreshOnce() {
		const [liveResult, unavailableResult, deviceResult] = await Promise.all([
			loadFilesystems(),
			withToast(() => client.call<UnavailableFilesystem[]>('fs.unavailable.list')),
			withToast(() => client.call<BlockDevice[]>('device.list')),
		]);
		if (liveResult) filesystems = liveResult;
		if (unavailableResult) unavailableFilesystems = unavailableResult;
		if (deviceResult) devices = deviceResult;
		// Drop pending-evacuation markers once the live state confirms
		// them (or the device vanished, or the marker went stale — an
		// evacuation that finished instantly never shows `evacuating`).
		for (const [p, t] of Object.entries(pendingEvacuation)) {
			const dev = filesystems.flatMap(f => f.devices).find(d => d.path === p);
			if (!dev || dev.state === 'evacuating' || Date.now() - t > 30_000) {
				delete pendingEvacuation[p];
			}
		}
		// SMART health for the add-device candidate summaries (best-effort;
		// virtual disks / no-SMART setups just render "no SMART").
		diskHealth = await client.call<DiskHealth[]>('system.disks').catch(() => []);
		// Refresh TPM bind state for encrypted filesystems in parallel.
		// Non-encrypted FSes are skipped — the engine would return
		// `tpm_available` correctly but `bound: false` is uninteresting.
		const encrypted = filesystems.filter((fs) => fs.options.encrypted);
		const results = await Promise.all(
			encrypted.map(async (fs) => {
				try {
					const status = await client.call<TpmBindStatus>('fs.tpm.status', { name: fs.name });
					return [fs.name, status] as const;
				} catch {
					return null;
				}
			})
		);
		const next: Record<string, TpmBindStatus> = {};
		for (const r of results) if (r) next[r[0]] = r[1];
		tpmStatus = next;

		// Pull scrub state for every FS (including unmounted — the
		// engine reads from persistent state and only does the
		// pgrep cross-check for mounted FSes). Errors here are
		// surfaced as "Never scrubbed" rather than blocking the
		// page render.
		const scrubResults = await Promise.all(
			filesystems.map(async (fs) => {
				try {
					const s = await client.call<ScrubStatus>('fs.scrub.status', { name: fs.name });
					return [fs.name, s] as const;
				} catch { return null; }
			})
		);
		const nextScrub: Record<string, ScrubStatus> = {};
		for (const r of scrubResults) if (r) nextScrub[r[0]] = r[1];
		scrubStatuses = nextScrub;
		updateScrubPolling();

		const removalResults = await Promise.all(
			filesystems.filter((fs) => fs.mounted).map(async (fs) => {
				try {
					const jobs = await client.call<Job[]>('fs.device.remove.status', { filesystem: fs.name });
					return [fs.name, jobs] as const;
				} catch { return null; }
			})
		);
		const wasRunning = new Set(Object.values(removals).flat().filter((j) => j.state === 'running').map((j) => j.id));
		const nextRemovals: Record<string, Job[]> = {};
		for (const r of removalResults) if (r) nextRemovals[r[0]] = r[1];
		for (const job of Object.values(nextRemovals).flat()) {
			if (job.state === 'succeeded' && wasRunning.has(job.id)) toastSuccess(i18n.t('filesystems.removedDevice', { device: job.target, fs: job.filesystem }));
		}
		removals = nextRemovals;

		// fsck state is only meaningful for unmounted filesystems (an
		// offline check can't run while mounted), so only fetch for those.
		const fsckResults = await Promise.all(
			filesystems.filter((fs) => !fs.mounted).map(async (fs) => {
				try {
					const s = await client.call<FsckStatus>('fs.fsck.status', { name: fs.name });
					return [fs.name, s] as const;
				} catch { return null; }
			})
		);
		const nextFsck: Record<string, FsckStatus> = {};
		for (const r of fsckResults) if (r) nextFsck[r[0]] = r[1];
		fsckStatuses = nextFsck;
		updateFsckPolling();
		// Probe host-level TPM availability: re-use any existing
		// status if we have one (same value across all FSes), or
		// fire a one-off `fs.tpm.status` against a sentinel name
		// when no encrypted FS exists yet (the engine's tpm_status
		// doesn't actually require the FS to exist — it just reports
		// the host's `/dev/tpmrm0` presence). Without this, the
		// create-wizard's "Bind to TPM" checkbox would be hidden on
		// every fresh box that hasn't created an FS yet.
		const anyStatus = Object.values(next)[0];
		if (anyStatus) {
			hostTpmAvailable = anyStatus.tpm_available;
		} else {
			try {
				const probe = await client.call<TpmBindStatus>('fs.tpm.status', { name: '__host_probe' });
				hostTpmAvailable = probe.tpm_available;
			} catch {
				hostTpmAvailable = false;
			}
		}
	}

	async function bindTpm(fs: Filesystem) {
		const ok = await confirm(
			i18n.t('filesystems.bindConfirmTitle', { name: fs.name }),
			i18n.t('filesystems.bindConfirmBody'),
			{ confirmLabel: i18n.t('filesystems.bind') }
		);
		if (!ok) return;
		await withToast(
			() => client.call<TpmBindStatus>('fs.tpm.bind', { name: fs.name }),
			i18n.t('filesystems.sealedToTpm', { name: fs.name })
		);
		await refresh();
	}

	async function unbindTpm(fs: Filesystem) {
		const ok = await confirm(
			i18n.t('filesystems.unbindConfirmTitle', { name: fs.name }),
			i18n.t('filesystems.unbindConfirmBody'),
			{ confirmLabel: i18n.t('filesystems.unbind') }
		);
		if (!ok) return;
		await withToast(
			() => client.call<TpmBindStatus>('fs.tpm.unbind', { name: fs.name }),
			i18n.t('filesystems.tpmSealRemoved', { name: fs.name })
		);
		await refresh();
	}

	// ── Tiering profile logic ────────────────────────────────────

	function selectedDeviceObjects(): BlockDevice[] {
		return selectedPaths
			.map(p => devices.find(d => d.path === p))
			.filter(Boolean) as BlockDevice[];
	}

	function buildProfiles(): TieringProfile[] {
		const sel = selectedDeviceObjects();
		const { hasNvme, hasSsd, hasHdd } = tierCapabilities(sel);
		const hasFast = hasNvme || hasSsd;
		const hasSlow = hasHdd;
		const has3Tiers = hasNvme && (hasSsd || hasHdd);

		// Single label for single-tier: use filesystem name as group
		const singleLabels: Record<string, string> = {};
		sel.forEach(d => { singleLabels[d.path] = newName; });

		// Write-cache labels: fast = nvme/ssd → "fast", hdd → "slow"
		const wcLabels: Record<string, string> = {};
		sel.forEach(d => { wcLabels[d.path] = diskTier(d) === 'hdd' ? 'slow' : diskTier(d) === 'unknown' ? 'unknown' : 'fast'; });

		// Full-tier labels by device class
		const ftLabels: Record<string, string> = {};
		sel.forEach(d => { ftLabels[d.path] = diskTier(d); });

		// Full-tier targets
		let ftFg: string | null = null;
		let ftMeta: string | null = null;
		let ftBg: string | null = null;
		let ftPromote: string | null = null;
		if (hasNvme) {
			ftFg = 'nvme'; ftMeta = 'nvme';
			if (hasHdd) { ftBg = 'hdd'; if (hasSsd) ftPromote = 'ssd'; }
			else if (hasSsd) { ftBg = 'ssd'; }
		}

		const recommended = hasNvme && (hasSsd || hasHdd) ? 'full_tiering'
			: hasFast && hasSlow ? 'write_cache'
			: 'single';

		return [
			{
				id: 'single',
				name: i18n.t('filesystems.profileSingleName'),
				tagline: i18n.t('filesystems.profileSingleTagline'),
				description: i18n.t('filesystems.profileSingleDesc'),
				available: true,
				recommended: recommended === 'single',
				foreground_target: null,
				metadata_target: null,
				background_target: null,
				promote_target: null,
				device_labels: {},
			},
			{
				id: 'write_cache',
				name: i18n.t('filesystems.profileWriteCacheName'),
				tagline: i18n.t('filesystems.profileWriteCacheTagline'),
				description: i18n.t('filesystems.profileWriteCacheDesc'),

				available: hasFast && hasSlow,
				recommended: recommended === 'write_cache',
				foreground_target: 'fast',
				metadata_target: 'fast',
				background_target: 'slow',
				promote_target: null,
				device_labels: wcLabels,
			},
			{
				id: 'full_tiering',
				name: i18n.t('filesystems.profileFullTieringName'),
				tagline: i18n.t('filesystems.profileFullTieringTagline'),
				description:
					i18n.t('filesystems.profileFullTieringDesc') +
					(!has3Tiers ? i18n.t('filesystems.profileFullTieringDescSuffix') : ''),
				available: has3Tiers,
				recommended: recommended === 'full_tiering',
				foreground_target: ftFg,
				metadata_target: ftMeta,
				background_target: ftBg,
				promote_target: ftPromote,
				device_labels: ftLabels,
			},
			{
				id: 'none',
				name: i18n.t('filesystems.profileNoneName'),
				tagline: i18n.t('filesystems.profileNoneTagline'),
				description: i18n.t('filesystems.profileNoneDesc'),
				available: true,
				recommended: false,
				foreground_target: null,
				metadata_target: null,
				background_target: null,
				promote_target: null,
				device_labels: {},
			},
			{
				id: 'manual',
				name: i18n.t('filesystems.profileManualName'),
				tagline: i18n.t('filesystems.profileManualTagline'),
				description: i18n.t('filesystems.profileManualDesc'),
				available: true,
				recommended: false,
				foreground_target: manualFgTarget || null,
				metadata_target: manualMetaTarget || null,
				background_target: manualBgTarget || null,
				promote_target: manualPromoteTarget || null,
				device_labels: { ...manualLabels },
			},
		];
	}

	function activeProfile(): TieringProfile {
		return buildProfiles().find(p => p.id === wizardProfile) ?? buildProfiles()[0];
	}

	function buildFormatCommand(): string[] {
		const profile = activeProfile();
		const args = ['bcachefs', 'format', `--fs_label=${newName}`];

		if (replicas > 1) args.push(`--replicas=${replicas}`);
		{
			const comp = combineCompression(compression, compressionLevel);
			if (comp) args.push(`--compression=${comp}`);
		}
		if (profile.foreground_target) args.push(`--foreground_target=${profile.foreground_target}`);
		if (profile.metadata_target) args.push(`--metadata_target=${profile.metadata_target}`);
		if (profile.background_target) args.push(`--background_target=${profile.background_target}`);
		if (profile.promote_target) args.push(`--promote_target=${profile.promote_target}`);
		if (encryption) args.push('--encrypted');
		if (erasureCode) args.push('--erasure_code');
		if (dataChecksum) args.push(`--data_checksum=${dataChecksum}`);
		if (metadataChecksum) args.push(`--metadata_checksum=${metadataChecksum}`);
		if (bucketSize) args.push(`--bucket=${bucketSize}`);
		if (encodedExtentMax) args.push(`--encoded_extent_max=${encodedExtentMax}`);

		const hasTargets = !!(profile.foreground_target || profile.metadata_target || profile.background_target || profile.promote_target);
		for (const path of selectedPaths) {
			const label = profile.device_labels[path];
			if (label) {
				args.push(`--label=${label}`);
			} else if (hasTargets) {
				args.push(`--label=${newName}`);
			}
			args.push(path);
		}

		return args;
	}

	function buildMountCommand(): string[] {
		const deviceArg = selectedPaths.join(':');
		const opts = ['prjquota'];
		if (versionUpgrade) opts.push(`version_upgrade=${versionUpgrade}`);
		if (degraded) opts.push('degraded');
		if (verbose) opts.push('verbose');
		if (mountFsck) opts.push('fsck');
		if (journalFlushDisabled) opts.push('journal_flush_disabled');
		if (journalFlushDelay) opts.push(`journal_flush_delay=${journalFlushDelay}`);
		return ['bcachefs', 'mount', '-o', opts.join(','), deviceArg, `/fs/${newName}`];
	}

	function formatCommandLines(args: string[]): string {
		if (args.length <= 4) return args.join(' ');
		const parts: string[] = [args[0] + ' ' + args[1]]; // "bcachefs format"
		for (let i = 2; i < args.length; i++) {
			const arg = args[i];
			if (arg.startsWith('--label=')) {
				// Per-device group: label + device path on one line
				const next = args[i + 1] && !args[i + 1].startsWith('--') ? ' ' + args[++i] : '';
				parts.push('  ' + arg + next);
			} else if (arg.startsWith('--')) {
				// Global option
				parts.push('  ' + arg);
			} else {
				// Bare device path (no label)
				parts.push('  ' + arg);
			}
		}
		return parts.join(' \\\n');
	}

	$effect(() => {
		if (erasureCode && replicas < 2) replicas = 2;
		if (erasureCode && selectedPaths.length < 3) erasureCode = false;
	});

	function diskNeedsPreparation(dev: BlockDevice): boolean {
		return dev.dev_type === 'disk' && (!!dev.fs_type || !!dev.partition_table_type || devices.some(child => child.parent_path === dev.path && child.dev_type === 'part'));
	}

	async function createFs() {
		if (deniedByRole()) return;
		if (creating) return;
		if (!newName || selectedPaths.length === 0) return;
		if (erasureCode && selectedPaths.length < replicas + 1) return;
		if (encryption && (!passphrase || passphrase !== passphraseConfirm)) return;
		const profile = activeProfile();
		creating = true;
		const currentDevices = await withToast(() => client.call<BlockDevice[]>('device.list'));
		if (!currentDevices) { creating = false; return; }
		const changed = selectedPaths.some(path => {
			const prior = devices.find(device => device.path === path);
			const current = currentDevices.find(device => device.path === path);
			return !prior || !current || prior.size_bytes !== current.size_bytes || prior.dev_type !== current.dev_type
				|| prior.serial !== current.serial || prior.stable_id !== current.stable_id || current.in_use;
		});
		devices = currentDevices;
		if (changed) {
			creating = false;
			wizardStep = 1;
			selectedPaths = [];
			toastError(i18n.t('filesystems.deviceChanged'));
			return;
		}
		const paths = selectedPaths.filter(path => {
			const dev = currentDevices.find(device => device.path === path);
			return dev && dev.dev_type === 'disk' && !dev.in_use && diskNeedsPreparation(dev);
		});
		let prepareDisks: DiskPreparation[] = [];
		if (paths.length) {
			const inspected = await withToast(() => client.call<DiskPreparation[]>('device.prepare.inspect', { paths }));
			if (!inspected) { creating = false; await refresh(); return; }
			prepareDisks = inspected;
			// RISK PREVIEW + typed confirmation (R2.1-04). The preview NAMES the
			// disks, their models and every partition that dies with them. The typed
			// token is the pool name. This dialog is NOT the safety boundary:
			// `fs.create` demands a matching `device.prepare.inspect` snapshot per
			// whole disk and is RootEquivalent server-side
			// (atnas-storage/src/filesystem.rs `checked_preparation`; router/fs.rs
			// `requires_root_equivalent`). The dialog only makes the operator read
			// what the engine is about to erase.
			const selectedDisks = devices.filter((device) => paths.includes(device.path));
			const eraseFacts = formatRiskFacts(newName, selectedDisks, inspected);
			const approved = await confirmDangerous(
				i18n.t('filesystems.eraseDisksConfirm'),
				riskMessage(eraseFacts, (key, params) => i18n.t(key, params)),
				newName,
				{ confirmLabel: i18n.t('filesystems.eraseDisksConfirmLabel') }
			);
			if (!approved) { creating = false; return; }
		}
		const ok = await withToast(
			() => client.call('fs.create', {
				name: newName,
				devices: selectedPaths.map(path => ({
					path,
					label: profile.device_labels[path] || undefined,
				})),
				prepare_disks: prepareDisks,
				replicas,
				compression: combineCompression(compression, compressionLevel) || undefined,
				foreground_target: profile.foreground_target || undefined,
				metadata_target: profile.metadata_target || undefined,
				background_target: profile.background_target || undefined,
				promote_target: profile.promote_target || undefined,
				erasure_code: erasureCode || undefined,
				encryption: encryption || undefined,
				passphrase: encryption ? passphrase : undefined,
				store_key: encryption ? storeKey : undefined,
				bind_to_tpm: encryption && storeKey && bindToTpm ? true : undefined,
				data_checksum: dataChecksum || undefined,
				metadata_checksum: metadataChecksum || undefined,
				bucket_size: bucketSize || undefined,
				encoded_extent_max: encodedExtentMax || undefined,
				version_upgrade: versionUpgrade || undefined,
				journal_flush_delay: journalFlushDelay ? parseInt(journalFlushDelay) : undefined,
			}, 300_000),
			i18n.t('filesystems.created', { name: newName })
		);
		creating = false;
		if (ok === undefined && prepareDisks.length) {
			wizardStep = 1;
			selectedPaths = [];
			await refresh();
		}
		if (ok !== undefined) {
			wizardStep = 0;
			newName = 'first';
			selectedPaths = [];
			wizardProfile = 'single';
			manualLabels = {};
			manualFgTarget = '';
			manualMetaTarget = '';
			manualBgTarget = '';
			manualPromoteTarget = '';
			erasureCode = false;
			versionUpgrade = '';
			encryption = false;
			passphrase = '';
			passphraseConfirm = '';
			storeKey = true;
			bindToTpm = false;
			dataChecksum = '';
			metadataChecksum = '';
			bucketSize = '';
			encodedExtentMax = '';
			degraded = false;
			verbose = false;
			mountFsck = false;
			journalFlushDisabled = false;
			journalFlushDelay = '';
			await refresh();
		}
	}

	function openWizard() {
		newName = 'first';
		selectedPaths = [];
		wizardProfile = 'single';
		replicas = 1;
		compression = '';
		compressionLevel = '';
		// Auto-show partitions if no full disks are available
		const hasFullDisks = devices.some(d => !d.in_use && d.dev_type !== 'part');
		showPartitions = !hasFullDisks;
		manualLabels = {};
		manualFgTarget = '';
		manualMetaTarget = '';
		manualBgTarget = '';
		manualPromoteTarget = '';
		erasureCode = false;
		showCreateAdvanced = false;
		showCreateCommands = false;
		wizardStep = 1;
	}

	function wizardNext() {
		if (wizardStep === 1) {
			// Auto-select recommended profile
			const rec = buildProfiles().find(p => p.recommended && p.available);
			if (rec) wizardProfile = rec.id;
		}
		wizardStep = (wizardStep + 1) as 1 | 2 | 3;
	}

	/**
	 * Destroy a pool: unmount, then wipe the superblock from every member.
	 *
	 * RISK PREVIEW: the confirmation names the pool, every member disk (path,
	 * model, size), the capacity that disappears, and — via `fs.dependents` —
	 * every subvolume, app, VM, backup job and share that lives on it. The typed
	 * token is the pool name, and the engine independently requires
	 * `confirm_name === name` (atnas-storage/src/filesystem.rs `destroy()`), an
	 * admin-only role, `check_filesystem_in_use()` and a not-running scrub. The
	 * dialog is a courtesy, not the boundary.
	 */
	async function destroyFs(name: string) {
		if (deniedByRole()) return;
		const pool = filesystems.find((candidate) => candidate.name === name);
		let dependents: FsDependents | null = null;
		if (pool) {
			try {
				dependents = await client.call<FsDependents>('fs.dependents', { name });
			} catch {
				/* the engine re-checks and refuses; the preview just lacks the list */
			}
		}
		const facts: RiskFacts = pool
			? destroyRiskFacts(pool, devices, dependents)
			: {
					kind: 'destroy',
					token: name,
					pool: name,
					devices: [],
					dependents: [],
					subvolumes: [],
					children: [],
					capacity: null,
					serverGuarded: true,
					redundancy: null
				};
		if (!await confirmDangerous(
			i18n.t('filesystems.destroyConfirmTitle', { name }),
			riskMessage(facts, (key, params) => i18n.t(key, params)),
			name,
		)) return;
		await withToast(
			() => client.call('fs.destroy', { name, confirm_name: name }),
			i18n.t('filesystems.destroyed', { name })
		);
		await refresh();
	}

	async function forgetFs(fs: UnavailableFilesystem) {
		if (deniedByRole()) return;
		let dependents: FsDependents | null = null;
		try {
			dependents = await client.call<FsDependents>('fs.dependents', { name: fs.name });
		} catch { /* The backend still validates dependents before forgetting. */ }

		// RISK PREVIEW names the pool, its recorded members and its UUID; the typed
		// token is the pool name. Engine side: `confirm_name === name` AND
		// `expected_uuid` must equal the persisted UUID (filesystem.rs
		// `validate_forget`), plus the dependents re-check in router/fs.rs.
		const facts = forgetRiskFacts(fs.name, fs.uuid, fs.devices, dependents);
		if (!await confirmDangerous(
			i18n.t('filesystems.forgetConfirmTitle', { name: fs.name }),
			riskMessage(facts, (key, params) => i18n.t(key, params)),
			fs.name,
			{ confirmLabel: i18n.t('filesystems.forgetConfirmLabel') },
		)) return;

		await withToast(
			() => client.call('fs.forget', {
				name: fs.name,
				expected_uuid: fs.uuid,
				confirm_name: fs.name,
			}),
			i18n.t('filesystems.forgotten', { name: fs.name }),
		);
		await refresh();
	}

	let mountingFs = $state<string | null>(null);
	// Which filesystem's raw mount-failure output (#451 banner) is expanded.
	let rawErrShown = $state<string | null>(null);

	// Bring a pool up degraded (without its missing member), from the
	// mount-failure banner. Persists the degraded flag for subsequent boots.
	async function mountDegraded(fs: Filesystem) {
		if (!await confirm(
			i18n.t('filesystems.mountDegradedConfirm', { name: fs.name }),
			i18n.t('filesystems.mountDegradedBody')
		)) return;
		mountingFs = fs.name;
		await withToast(
			() => client.call('fs.mount', { name: fs.name, degraded: true }, 120000),
			i18n.t('filesystems.mountedDegraded', { name: fs.name })
		);
		mountingFs = null;
		await refresh();
	}

	async function toggleMount(fs: Filesystem) {
		if (fs.mounted) {
			if (
				!await confirm(
					i18n.t('filesystems.unmountConfirm', { name: fs.name }),
					i18n.t('filesystems.unmountBody')
				)
			)
				return;
		}
		const action = fs.mounted ? 'unmount' : 'mount';
		mountingFs = fs.name;
		// Mount and unmount invert each other (lib/undo.ts), so a successful toggle
		// offers Undo. The undo refresh is guarded on the filesystem still being
		// listed: the toast outlives this page, and a click after navigating away
		// must not repaint a list that is no longer on screen.
		const inverse = buildInverse(fs.mounted ? 'filesystems.unmount' : 'filesystems.mount', { name: fs.name });
		await withToast(
			() => fs.mounted
				? client.call('fs.unmount', { name: fs.name }, 120000)
				: client.call('fs.mount', { name: fs.name }, 120000),
			i18n.t(
				action === 'unmount' ? 'filesystems.unmountedToast' : 'filesystems.mountedToast',
				{ name: fs.name }
			),
			inverse
				? async () => {
					const outcome = await runUndo(inverse, undoDispatcher((method, params) => client.call(method, params)));
					if (outcome.ok && filesystems.some((entry) => entry.name === fs.name)) await refresh();
					return outcome;
				}
				: undefined
		);
		mountingFs = null;
		await refresh();
	}

	// ── Per-device action busy state (#479) ──
	// While a device action RPC is in flight, every button on that
	// row disables — a slow operation must not be hammerable, and the
	// ghosted row is itself the "something is happening" signal.
	let busyDevices = $state<Record<string, boolean>>({});
	/** Devices we just told the engine to evacuate, displayed as
	 * `evacuating` until a refresh observes the real state flip.
	 * bcachefs takes a moment to persist the state, and in that gap
	 * the row would otherwise re-offer Evacuate (#479). Value is the
	 * time the marker was set, so a stuck marker (instant-finish
	 * evacuation that never shows `evacuating`) expires. */
	let pendingEvacuation = $state<Record<string, number>>({});

	async function runDeviceAction(devicePath: string, fn: () => Promise<unknown>) {
		busyDevices[devicePath] = true;
		try {
			await fn();
		} finally {
			delete busyDevices[devicePath];
		}
	}

	async function addDevice(fsName: string) {
		if (!addDevicePath) return;
		await runDeviceAction(addDevicePath, async () => {
			const ok = await withToast(
				() => client.call('fs.device.add', {
					filesystem: fsName,
					device: {
						path: addDevicePath,
						label: addDeviceLabel || undefined,
						durability: addDeviceDurability !== '' ? parseInt(addDeviceDurability) : undefined,
					},
				}),
				i18n.t('filesystems.deviceAdded', { device: addDevicePath, fs: fsName })
			);
			if (ok !== undefined) {
				addDeviceFs = null;
				addDevicePath = '';
				addDeviceLabel = '';
				addDeviceDurability = '1';
				await refresh();
			}
		});
	}

	/** The engine runs removals as background jobs (#1032): this only starts
	 * one. Its outcome arrives through `fs.device.remove.status`. */
	async function startRemoval(fsName: string, device: string, force: boolean) {
		const job = await withToast(() => client.call<Job>('fs.device.remove', { filesystem: fsName, device, force }));
		if (job) {
			toastInfo(i18n.t('filesystems.removalStarted', { device, fs: fsName }), {
				href: '/operations',
				label: i18n.t('filesystems.viewOperations')
			});
		}
		await refresh();
	}

	function runningRemoval(fsName: string, device: string): boolean {
		return (removals[fsName] ?? []).some((j) => j.target === device && j.state === 'running');
	}

	/** The latest removal of each device, when it ended without removing it. */
	function removalNotices(fsName: string): Job[] {
		const latest = new Map<string, Job>();
		for (const job of removals[fsName] ?? []) latest.set(job.target, job);
		return [...latest.values()].filter((j) => (j.state === 'refused' || j.state === 'failed') && !dismissedRemovals[j.id]);
	}

	/**
	 * Remove one device from a mounted pool.
	 *
	 * RISK PREVIEW: names the device, its size/model, the pool it leaves and the
	 * consequence (bcachefs migrates its data off first, which can run for
	 * hours). Typed token is the device path.
	 *
	 * ENGINE FINDING (reported, not papered over): `fs.device.remove` has NO
	 * server-side typed confirmation — `DeviceActionRequest` carries only
	 * `filesystem`, `device`, `force`. What the engine does enforce is an
	 * admin-only role, the preflight "mounted + is a member" (router/fs.rs →
	 * filesystem.rs `device_remove_preflight`), and after the run it re-reads the
	 * pool and fails if the member is still there. That is the authorization
	 * boundary; the typed box is defence in depth, never the gate.
	 */
	async function removeDevice(fsName: string, devicePath: string) {
		if (deniedByRole()) return;
		const pool = filesystems.find((candidate) => candidate.name === fsName);
		if (!pool) return;
		const facts = removeRiskFacts(pool, devicePath, devices);
		if (
			!await confirmDangerous(
				i18n.t('filesystems.removeConfirm', { device: devicePath }),
				riskMessage(facts, (key, params) => i18n.t(key, params)),
				devicePath
			)
		)
			return;
		await runDeviceAction(devicePath, () => startRemoval(fsName, devicePath, false));
	}

	/** Offered only after bcachefs refused the safe remove — typically the
	 * device still holds data/metadata it won't migrate on its own (e.g.
	 * removal would drop below the configured replicas). Rather than
	 * dead-end the user in the terminal with `--force` (#554), show the
	 * real reason and gate the force remove the engine already supports. */
	async function forceRemoveDevice(fsName: string, job: Job) {
		const devicePath = job.target;
		const pool = filesystems.find((candidate) => candidate.name === fsName);
		const facts = pool ? removeRiskFacts(pool, devicePath, devices, { force: true }) : null;
		const base = i18n.t('filesystems.forceRemoveBody', {
			device: devicePath,
			error: job.error ?? ''
		});
		const forced = await confirmDangerous(
			i18n.t('filesystems.forceRemoveConfirm', { device: devicePath }),
			facts ? `${riskMessage(facts, (key, params) => i18n.t(key, params))} ${base}` : base,
			devicePath
		);
		if (!forced) return;
		await runDeviceAction(devicePath, () => startRemoval(fsName, devicePath, true));
	}

	/** Force-remove a missing/dead member by its slot index (#466/#473).
	 * The disk is gone so nothing can be migrated off — relies on the
	 * replicas surviving on the remaining devices. */
	async function removeMissingDevice(fsName: string, dev: FilesystemDevice) {
		if (deniedByRole()) return;
		const idx = dev.member_index;
		if (idx == null) return;
		const pool = filesystems.find((candidate) => candidate.name === fsName);
		const facts = pool ? removeRiskFacts(pool, dev.path, devices, { force: true }) : null;
		const preview = facts ? riskMessage(facts, (key, params) => i18n.t(key, params)) : '';
		if (
			!await confirmDangerous(
				i18n.t('filesystems.forceRemoveMissingConfirm', { slot: idx }),
				`${preview} ${i18n.t('filesystems.forceRemoveMissingBody', { fs: fsName })}`,
				dev.path,
				{ confirmLabel: i18n.t('filesystems.forceRemove') }
			)
		)
			return;
		await runDeviceAction(dev.path, () => startRemoval(fsName, String(idx), true));
	}

	/**
	 * Evacuate every extent off one device.
	 *
	 * RISK PREVIEW: names the device and what it means (the pool keeps serving,
	 * the device is drained, a multi-hour background migration starts). Typed
	 * token is the device path.
	 *
	 * ENGINE FINDING (reported): `fs.device.evacuate` also has NO typed
	 * confirmation server-side. Guards: admin-only role, "filesystem must be
	 * mounted", and a single-flight refusal of a second evacuation of the same
	 * device (`self.evacuating`, filesystem.rs `device_evacuate`).
	 */
	async function evacuateDevice(fsName: string, devicePath: string) {
		if (deniedByRole()) return;
		const pool = filesystems.find((candidate) => candidate.name === fsName);
		if (!pool) return;
		const facts = evacuateRiskFacts(pool, devicePath, devices);
		if (
			!await confirmDangerous(
				i18n.t('filesystems.evacuateConfirm', { device: devicePath }),
				riskMessage(facts, (key, params) => i18n.t(key, params)),
				devicePath,
				{ confirmLabel: i18n.t('filesystems.evacuateLabel') }
			)
		) return;
		await runDeviceAction(devicePath, async () => {
			let started = false;
			await withToast(
				async () => {
					await client.call('fs.device.evacuate', { filesystem: fsName, device: devicePath });
					started = true;
				},
				i18n.t('filesystems.evacuating', { device: devicePath })
			);
			if (started) pendingEvacuation[devicePath] = Date.now();
			await refresh();
			startEvacuationPolling();
		});
	}

	async function setDeviceState(fsName: string, devicePath: string, state: DeviceState) {
		if (state === 'ro') {
			if (
				!await confirm(
					i18n.t('filesystems.setRoConfirm', { device: devicePath }),
					i18n.t('filesystems.setRoBody')
				)
			)
				return;
		}
		await runDeviceAction(devicePath, async () => {
			await withToast(
				() => client.call('fs.device.set_state', { filesystem: fsName, device: devicePath, state }),
				i18n.t('filesystems.deviceStateSet', { device: devicePath, state })
			);
			await refresh();
		});
	}

	async function onlineDevice(fsName: string, devicePath: string) {
		if (deniedByRole()) return;
		await runDeviceAction(devicePath, async () => {
			await withToast(
				() => client.call('fs.device.online', { filesystem: fsName, device: devicePath }),
				i18n.t('filesystems.deviceOnline', { device: devicePath })
			);
			await refresh();
		});
	}

	async function offlineDevice(fsName: string, devicePath: string) {
		if (deniedByRole()) return;
		if (!await confirm(i18n.t('filesystems.offlineConfirm', { device: devicePath }))) return;
		await runDeviceAction(devicePath, async () => {
			await withToast(
				() => client.call('fs.device.offline', { filesystem: fsName, device: devicePath }),
				i18n.t('filesystems.deviceOffline', { device: devicePath })
			);
			await refresh();
		});
	}

	function openEditOptions(fs: Filesystem) {
		if (editOptionsFs === fs.name) {
			editOptionsFs = null;
			return;
		}
		editOptionsFs = fs.name;
		({ algo: editCompression, level: editCompressionLevel } = splitCompression(fs.options.compression));
		({ algo: editBgCompression, level: editBgCompressionLevel } = splitCompression(fs.options.background_compression));
		editForegroundTarget = fs.options.foreground_target ?? '';
		editBackgroundTarget = fs.options.background_target ?? '';
		editMetadataTarget = fs.options.metadata_target ?? '';
		editPromoteTarget = fs.options.promote_target ?? '';
	editErasureCode = fs.options.erasure_code ?? false;
		editDataChecksum = fs.options.data_checksum ?? 'none';
		editMetadataChecksum = fs.options.metadata_checksum ?? 'none';
		editVersionUpgrade = fs.options.version_upgrade ?? '';
		editDataReplicas = fs.options.data_replicas ?? 1;
		editMetadataReplicas = fs.options.metadata_replicas ?? 1;
		editMoveIos = fs.options.move_ios_in_flight ?? 32;
		editMoveBytes = fs.options.move_bytes_in_flight ?? '';
		editDegraded = fs.options.degraded ?? false;
		editVerbose = fs.options.verbose ?? false;
		editFsck = fs.options.fsck ?? false;
		editJournalFlushDisabled = fs.options.journal_flush_disabled ?? false;
		editJournalFlushDelay = fs.options.journal_flush_delay?.toString() ?? '';
		showEditAdvanced = false;
	}

	async function lockFs(fs: Filesystem) {
		// Pre-lock impact preview: ask the engine which apps/VMs/shares/
		// backups touch this filesystem, then surface the concrete list
		// in the confirm dialog. Failure to fetch is non-fatal — falls
		// back to the generic warning, same as before this PR (#86).
		let detail: string | null = null;
		let willStop = false;
		try {
			const deps = await client.call<FsDependents>('fs.dependents', { name: fs.name });
			detail = summarizeDependents(deps);
			// Apps and VMs get actively stopped by the engine before
			// unmount (PR-B follow-up). Shares/backups are left alone
			// (the engine's lock_with_dependents comments explain why)
			// — they'll error gracefully on the next access.
			willStop = deps.apps.length > 0 || deps.vms.length > 0;
		} catch { /* non-fatal — render the generic message */ }

		let message: string;
		if (detail && willStop) {
			message = i18n.t('filesystems.lockBodyStops', { detail });
		} else if (detail) {
			message = i18n.t('filesystems.lockBodyDeps', { detail });
		} else {
			message = i18n.t('filesystems.lockBodyGeneric');
		}

		const ok = await confirm(i18n.t('filesystems.lockConfirmTitle', { name: fs.name }), message, {
			confirmLabel: willStop ? i18n.t('filesystems.stopAndLock') : i18n.t('filesystems.lock')
		});
		if (!ok) return;
		// Bumped timeout: the engine cascade can take up to ~60s if a VM
		// drags on graceful shutdown. The default 120s already covered
		// long unmounts; this comment is just to document expectations.
		await withToast(
			() => client.call('fs.lock', { name: fs.name }, 120000),
			i18n.t('filesystems.lockedToast', { name: fs.name }),
		);
		await refresh();
	}

	async function doUnlock(name: string) {
		// Imperative dialog (mounted in root layout) — same UX, but
		// also reachable from Apps/VMs pages via the locked-FS badge.
		if (await unlockFs(name)) {
			await refresh();
		}
	}

	async function saveOptions(fsName: string) {
		await withToast(
			() => client.call('fs.options.update', {
				name: fsName,
				compression: combineCompression(editCompression, editCompressionLevel) || 'none',
				background_compression: combineCompression(editBgCompression, editBgCompressionLevel) || 'none',
				foreground_target: editForegroundTarget || 'none',
				background_target: editBackgroundTarget || 'none',
				metadata_target: editMetadataTarget || 'none',
				promote_target: editPromoteTarget || 'none',
				erasure_code: editErasureCode,
				data_checksum: editDataChecksum || 'none',
				metadata_checksum: editMetadataChecksum || 'none',
				data_replicas: editDataReplicas,
				metadata_replicas: editMetadataReplicas,
				move_ios_in_flight: editMoveIos,
				move_bytes_in_flight: editMoveBytes || undefined,
				version_upgrade: editVersionUpgrade || undefined,
				degraded: editDegraded || undefined,
				verbose: editVerbose || undefined,
				fsck: editFsck || undefined,
				journal_flush_disabled: editJournalFlushDisabled || undefined,
				journal_flush_delay: editJournalFlushDelay ? parseInt(editJournalFlushDelay) : undefined,
			}, 60_000),
			i18n.t('filesystems.optionsUpdated', { fs: fsName })
		);
		editOptionsFs = null;
		await refresh();
	}

	// Auto-load health data when filesystem details are expanded
	$effect(() => {
		const fs = expandedFs;
		if (fs) {
			healthFs = fs;
			refreshHealth(fs);
		} else {
			healthFs = null;
			scrubStatus = null;
			reconcileStatus = null;
		}
	});

	async function refreshHealth(fsName: string) {
		healthLoading = true;
		try {
			[scrubStatus, reconcileStatus] = await Promise.all([
				client.call<ScrubStatus>('fs.scrub.status', { name: fsName }),
				client.call<ReconcileStatus>('fs.reconcile.status', { name: fsName }),
			]);
		} catch {
			// Individual calls may fail
		}
		healthLoading = false;
	}

	async function startScrub(fsName: string) {
		await withToast(
			() => client.call('fs.scrub.start', { name: fsName }),
			i18n.t('filesystems.scrubStarted', { name: fsName })
		);
		await refreshHealth(fsName);
	}

	function toggleDevice(path: string) {
		if (selectedPaths.includes(path)) {
			selectedPaths = selectedPaths.filter(p => p !== path);
		} else {
			selectedPaths = [...selectedPaths, path];
		}
		if (selectedPaths.length <= 1) { replicas = 1; erasureCode = false; }
		else if (erasureCode && selectedPaths.length < replicas + 1) erasureCode = false;
	}

	function availableDevices(): BlockDevice[] {
		return devices.filter(d => !d.in_use && (showPartitions || d.dev_type !== 'part'));
	}

	// ── Compression algorithm:level helpers (#491) ──
	// bcachefs accepts `<algo>:<level>` — a quick level on ingress
	// (foreground) and a deeper level for background recompression.
	// Only zstd and gzip have a level knob; lz4 doesn't.
	function compressionMaxLevel(algo: string): number | null {
		return algo === 'zstd' ? 22 : algo === 'gzip' ? 9 : null;
	}
	/** Split a stored spec ("zstd:15") into its algorithm and level. */
	function splitCompression(spec: string | null | undefined): { algo: string; level: string } {
		if (!spec || spec === 'none') return { algo: '', level: '' };
		const [algo, level] = spec.split(':');
		return { algo, level: level ?? '' };
	}
	/** Combine an algorithm + level back into a spec the engine accepts. */
	function combineCompression(algo: string, level: string): string {
		if (!algo) return '';
		return level && compressionMaxLevel(algo) !== null ? `${algo}:${level}` : algo;
	}

	/** Distinct device labels in a filesystem — the candidate tiering
	 * targets for foreground/background/metadata/promote (#434). */
	function deviceLabels(fs: Filesystem): string[] {
		return [...new Set(fs.devices.map((d) => d.label).filter((l): l is string => !!l))].sort();
	}

	/** Targetable labels for the data-target dropdowns (#507). bcachefs
	 * labels are hierarchical: a device labeled `hdd.spinner1` belongs to
	 * group `hdd`, and a data target can point at the whole group or the
	 * leaf. We surface every prefix of every device label so the operator
	 * can target a tier (`hdd`, `ssd`) — covering "all the spinners" in
	 * one pick — not just one device at a time. `group` = the label has
	 * descendants; `count` = devices it covers. */
	function targetOptions(fs: Filesystem): { value: string; group: boolean; count: number }[] {
		const labels = fs.devices.map((d) => d.label).filter((l): l is string => !!l);
		const prefixes = new Set<string>();
		for (const label of labels) {
			const parts = label.split('.');
			for (let i = 1; i <= parts.length; i++) prefixes.add(parts.slice(0, i).join('.'));
		}
		return [...prefixes].sort().map((value) => {
			const members = labels.filter((l) => l === value || l.startsWith(value + '.'));
			return { value, group: members.some((l) => l !== value), count: members.length };
		});
	}

	function availableDevicesForAdd(): BlockDevice[] {
		return devices.filter(d => !d.in_use && (showAddPartitions || d.dev_type !== 'part'));
	}

	/** Classify an Add Device candidate against the target pool (#472).
	 * A bcachefs disk whose superblock UUID matches this filesystem is
	 * either an offline member (re-attach it — wiping would destroy a
	 * disk that could just be brought back online) or a former, removed
	 * member (its data was evacuated; wipe is the correct path). Other
	 * bcachefs disks belong to a foreign pool. */
	function addCandidateKind(dev: BlockDevice, fs: Filesystem): 'plain' | 'offline_member' | 'former_member' | 'foreign' {
		if (dev.fs_type !== 'bcachefs') return 'plain';
		if (dev.fs_uuid && dev.fs_uuid === fs.uuid) {
			return fs.devices.some(d => d.missing) ? 'offline_member' : 'former_member';
		}
		return 'foreign';
	}

	/** Device path to hand fs.device.online to re-attach this missing
	 * member (#472): its own path when that disk is currently detected
	 * (e.g. it was offlined in place), else any available disk whose
	 * superblock UUID matches this pool — the member may have reappeared
	 * under a new kernel name. Null when no matching disk is present. */
	function reattachPath(fs: Filesystem, dev: FilesystemDevice): string | null {
		if (deviceBlock(dev.path)) return dev.path;
		const cand = devices.find(d => !d.in_use && d.fs_uuid && d.fs_uuid === fs.uuid);
		return cand?.path ?? null;
	}

	/** SMART health for a candidate disk, matched by path (whole-disk
	 * only; partitions inherit nothing). `undefined` when smartctl has
	 * no data — virtual disks, USB bridges, or SMART service disabled. */
	function smartFor(path: string): DiskHealth | undefined {
		return diskHealth.find(d => d.device === path);
	}

	function devDisplayState(dev: FilesystemDevice): string | null {
		// Show the device's actual bcachefs state (rw/ro/failed/spare/
		// evacuating). We used to synthesize an "evacuated" badge when
		// `has_data` parsed empty, but that lied: a still-evacuating disk
		// flipped to "evacuated" the moment the (fragile) has_data parse
		// came back empty, and could land on the wrong row. There's no
		// real "evacuated" device state — once a device is drained the
		// operator removes it and it disappears from the list. (#456)
		//
		// One exception: a just-started evacuation may not be visible in
		// dev.state yet (bcachefs persists it asynchronously). Show it
		// optimistically until refresh() confirms or expires the marker,
		// so the row doesn't re-offer Evacuate in the gap. (#479)
		if (pendingEvacuation[dev.path] && dev.state !== 'evacuating') return 'evacuating';
		return dev.state;
	}

	function stateColor(state: string | null): string {
		switch (state) {
			case 'rw': return 'bg-success/15 text-success-foreground';
			case 'ro': return 'bg-info/15 text-info-foreground';
			case 'failed': return 'bg-destructive/15 text-destructive-foreground';
			case 'spare': return 'bg-warning/15 text-warning-foreground';
			case 'evacuating': return 'bg-warning/15 text-warning-foreground animate-pulse';
			default: return 'bg-secondary text-muted-foreground';
		}
	}

	// ── Filesystem device table: user-selectable columns (#457) ──
	// Device / Label / State / Actions are always shown; these are
	// optional and persisted per-browser. Size/Type/Model/Serial join
	// the BlockDevice list (device.list); Clean + error counts come from
	// the per-device bcachefs IO error counters.
	const DEVICE_COLUMNS = [
		{ id: 'slot' },
		{ id: 'uuid' },
		{ id: 'size' },
		{ id: 'type' },
		{ id: 'rotational' },
		{ id: 'model' },
		{ id: 'serial' },
		{ id: 'clean' },
		{ id: 'read_err' },
		{ id: 'write_err' },
		{ id: 'csum_err' },
		{ id: 'data_allowed' },
		{ id: 'has_data' }
	] as const;
	const DEFAULT_DEVICE_COLS = ['slot', 'size', 'type', 'clean', 'has_data'];
	let visibleDeviceCols = $state<string[]>([...DEFAULT_DEVICE_COLS]);

	function colLabel(id: string): string {
		const keys: Record<string, string> = {
			slot: 'filesystems.colSlot',
			uuid: 'filesystems.colUuid',
			size: 'filesystems.colSize',
			type: 'filesystems.colType',
			rotational: 'filesystems.colRotational',
			model: 'filesystems.colModel',
			serial: 'filesystems.colSerial',
			clean: 'filesystems.colClean',
			read_err: 'filesystems.colReadErr',
			write_err: 'filesystems.colWriteErr',
			csum_err: 'filesystems.colCsumErr',
			data_allowed: 'filesystems.colDataAllowed',
			has_data: 'filesystems.colHasData'
		};
		return keys[id] ? i18n.t(keys[id]) : id;
	}

	function colOn(id: string): boolean {
		return visibleDeviceCols.includes(id);
	}
	function toggleCol(id: string) {
		visibleDeviceCols = colOn(id)
			? visibleDeviceCols.filter((c) => c !== id)
			: [...visibleDeviceCols, id];
		try { localStorage.setItem('fsDeviceCols', JSON.stringify(visibleDeviceCols)); } catch { /* ignore */ }
	}

	/** The BlockDevice (device.list) backing a filesystem member, by path. */
	function deviceBlock(path: string): BlockDevice | undefined {
		return devices.find((d) => d.path === path);
	}
	/** Total IO errors across read/write/checksum, or null if unknown (unmounted). */
	function devErrorTotal(dev: FilesystemDevice): number | null {
		if (dev.read_errors == null && dev.write_errors == null && dev.checksum_errors == null)
			return null;
		return (dev.read_errors ?? 0) + (dev.write_errors ?? 0) + (dev.checksum_errors ?? 0);
	}

	// ── Device-table column sorting (#531) ──────────────────────────────
	// One shared sort key applies to every filesystem's device table.
	type DevSortKey =
		| 'path' | 'label' | 'state' | 'slot' | 'uuid' | 'size' | 'type'
		| 'rotational' | 'model' | 'serial' | 'clean'
		| 'read_err' | 'write_err' | 'csum_err' | 'data_allowed' | 'has_data';
	let devSortKey = $state<DevSortKey>('slot');
	let devSortDir = $state<'asc' | 'desc'>('asc');
	function toggleDevSort(key: DevSortKey) {
		if (devSortKey === key) devSortDir = devSortDir === 'asc' ? 'desc' : 'asc';
		else { devSortKey = key; devSortDir = 'asc'; }
	}
	/** Comparable value for a device under the given sort key (number or string). */
	function devSortVal(dev: FilesystemDevice, key: DevSortKey): string | number {
		switch (key) {
			case 'path': return dev.path ?? '';
			case 'label': return dev.label ?? '';
			case 'state': return dev.missing ? 'missing' : (devDisplayState(dev) ?? '');
			case 'slot': return dev.member_index ?? -1;
			case 'uuid': return dev.uuid ?? '';
			case 'size': return deviceBlock(dev.path)?.size_bytes ?? -1;
			case 'type': return deviceBlock(dev.path)?.device_class ?? '';
			case 'rotational': return dev.rotational == null ? -1 : (dev.rotational ? 1 : 0);
			case 'model': return deviceBlock(dev.path)?.model ?? '';
			case 'serial': return deviceBlock(dev.path)?.serial ?? '';
			case 'clean': return devErrorTotal(dev) ?? -1;
			case 'read_err': return dev.read_errors ?? -1;
			case 'write_err': return dev.write_errors ?? -1;
			case 'csum_err': return dev.checksum_errors ?? -1;
			case 'data_allowed': return dev.data_allowed ?? '';
			case 'has_data': return dev.has_data ?? '';
		}
	}
	/** A sorted copy of a filesystem's devices under the current key/dir. */
	function sortedDevices(devs: FilesystemDevice[]): FilesystemDevice[] {
		const sign = devSortDir === 'asc' ? 1 : -1;
		return [...devs].sort((a, b) => {
			const av = devSortVal(a, devSortKey);
			const bv = devSortVal(b, devSortKey);
			let cmp =
				typeof av === 'number' && typeof bv === 'number'
					? av - bv
					: String(av).localeCompare(String(bv), undefined, { numeric: true });
			if (cmp === 0) cmp = (a.path ?? '').localeCompare(b.path ?? '', undefined, { numeric: true });
			return sign * cmp;
		});
	}

	// ── Derived desktop surfaces ────────────────────────────────────────
	// All three derive from the inventory already in memory, so the overview
	// strip, the topology list and the drawer cannot disagree with the pool cards
	// below (and none of them fetches anything of its own).

	/** Overview KPIs: counts, capacity, scrub state. See `storageOverview()`. */
	const overview = $derived(storageOverview(filesystems, scrubStatuses, devices));

	/** One row per physical device, joined to its pool. See `topologyRows()`. */
	const topology = $derived(topologyRows(filesystems, devices, diskHealth));

	/** The device whose detail drawer is open, resolved from the per-instance path. */
	const detailRow = $derived(
		view.detailDevice ? (topology.find((row) => row.path === view.detailDevice) ?? null) : null
	);
	const detailPool = $derived(
		detailRow?.pool ? (filesystems.find((pool) => pool.name === detailRow.pool) ?? null) : null
	);
	const detailHealth = $derived(
		detailRow ? (smartForDevice(diskHealth, detailRow.path) ?? null) : null
	);
	/**
	 * The risk preview shown INSIDE the drawer before any button is pressed:
	 * removing this device from its pool. `null` when the row is not a member, so
	 * an unassigned disk cannot offer a remove action.
	 */
	const detailRisk = $derived(
		detailRow && detailPool && detailRow.role === 'member'
			? removeRiskFacts(detailPool, detailRow.path, devices)
			: null
	);

	function openDisk(row: TopologyRow): void {
		view.detailDevice = row.path;
	}

	function closeDisk(): void {
		view.detailDevice = null;
	}

	/**
	 * The health badge on each pool card. Labels are literal catalog keys (never
	 * built from a variable) so the i18n audit can prove both locales carry them.
	 */
	function poolHealthBadge(pool: Filesystem): {
		label: string;
		variant: 'default' | 'secondary' | 'destructive' | 'outline';
	} {
		switch (poolHealth(pool)) {
			case 'online':
				return { label: i18n.t('filesystems.healthOnline'), variant: 'secondary' };
			case 'degraded':
				return { label: i18n.t('filesystems.healthDegraded'), variant: 'default' };
			case 'faulted':
				return { label: i18n.t('filesystems.healthFaulted'), variant: 'destructive' };
			default:
				return { label: i18n.t('filesystems.healthUnmounted'), variant: 'outline' };
		}
	}

	function classColor(cls: string): string {
		switch (cls) {
			case 'nvme': return 'bg-chart-5/15 text-chart-5';
			case 'ssd':  return 'bg-info/15 text-info-foreground';
			case 'mmc':  return 'bg-warning/15 text-warning-foreground';
			case 'hdd':  return 'bg-success/15 text-success-foreground';
			default:     return 'bg-secondary text-muted-foreground';
		}
	}
</script>


<!-- The window title bar is the heading in window mode, but the route needs a
     real page heading too, and the desktop app reads better with its title in the
     body. This is the ONE heading; the tabs below are navigation, not headings. -->
<PageHeader title={i18n.t('nav.filesystems')} subtitle={i18n.t('filesystems.pageHint')}>
	{#snippet actions()}
		{#if wizardStep !== 0 || !(loading || (fsListError && filesystems.length === 0 && unavailableFilesystems.length === 0))}
			<Button size="sm" onclick={() => wizardStep === 0 ? openWizard() : (wizardStep = 0)}>
				{wizardStep !== 0 ? i18n.t('common.cancel') : i18n.t('filesystems.create')}
			</Button>
		{/if}
	{/snippet}
</PageHeader>

<!-- Page-level tabs.
     Deliberately NO `history.replaceState` here: that writes the browser TAB's
     URL, and this view may be running inside a window while the tab sits on
     another route (C4). The tab is per-instance state; `?create` and the tab
     hash are read once by the route adapter, at mount. -->
<div class="mb-4 flex items-center gap-4 border-b border-border">
	<button
		onclick={() => setTab('manage')}
		class="px-3 py-2 text-sm font-medium transition-colors border-b-2 -mb-px
			{pageTab === 'manage' ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}"
	>{i18n.t('filesystems.tabManage')}</button>
	<button
		onclick={() => setTab('diagnostics')}
		class="px-3 py-2 text-sm font-medium transition-colors border-b-2 -mb-px
			{pageTab === 'diagnostics' ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}"
	>{i18n.t('filesystems.tabDiagnostics')}</button>
</div>

{#if pageTab === 'diagnostics'}
	{#await import('$lib/components/BcachefsDiagnostics.svelte')}
		<p class="p-6 text-sm text-muted-foreground">{i18n.t('filesystems.loadingDiagnostics')}</p>
	{:then module}
		<module.default />
	{:catch}
		<!-- A failed dynamic import is almost always a stale app shell
		     after an in-place upgrade: the cached page references asset
		     filenames that no longer exist, so the chunk 404s. Without
		     this catch the panel silently rendered blank (#503). -->
		<div class="rounded-lg border border-border bg-card p-6 text-sm">
			<p class="font-medium">{i18n.t('filesystems.diagnosticsLoadFailed')}</p>
			<p class="mt-1 text-muted-foreground">{i18n.t('filesystems.diagnosticsReloadHint')}</p>
			<Button size="sm" class="mt-3" onclick={() => location.reload()}>{i18n.t('common.reload')}</Button>
		</div>
	{/await}
{:else}

<!-- Desktop surfaces (R2.1-04), in the order an operator reads them:
     how much storage is healthy → which physical disks back it → the pools
     themselves. Both are derived; neither fetches. -->
<PoolOverview {overview} />

<DiskTopology
	rows={topology}
	empty={!loading && devices.length === 0}
	onSelect={openDisk}
/>

<DiskDrawer
	open={detailRow !== null}
	row={detailRow}
	poolName={detailRow?.pool ?? null}
	health={detailHealth}
	risk={detailRisk}
	canMutate={canMutate}
	onClose={closeDisk}
	onRemove={() => { if (detailRow?.pool) void removeDevice(detailRow.pool, detailRow.path); }}
	onEvacuate={() => { if (detailRow?.pool) void evacuateDevice(detailRow.pool, detailRow.path); }}
/>

<!-- Hidden until the list has loaded once: offering Create while the
     inventory is unknown suggests the pool is gone (#1051). -->


{#if wizardStep !== 0}
	<!--
		MODAL WIZARD (R2.1-04).

		The three-step create flow used to be an inline card in the page body: it
		pushed the inventory off screen and, in a window, competed with the
		window's own chrome. It is now a `ui/dialog` modal, which brings the focus
		trap, the scroll lock and Escape-through-the-dismiss-stack instead of a
		hand-rolled overlay (the ratchet forbids a new `fixed inset-0`).

		The pre-create summary is unchanged and still on the Review step: capacity
		(usable bytes after redundancy), the redundancy/compression choices and —
		on submit — the disk-erase risk preview naming every partition that dies.
	-->
	<Dialog.Root open={true} onOpenChange={(next) => { if (!next) wizardStep = 0; }}>
		<Dialog.Content class="max-h-[85vh] max-w-4xl overflow-y-auto" data-storage-wizard>
			<Dialog.Header>
				<Dialog.Title>{i18n.t('filesystems.createWizardTitle')}</Dialog.Title>
				<Dialog.Description>{i18n.t('filesystems.createWizardHint')}</Dialog.Description>
			</Dialog.Header>
			<!-- Step indicator -->
			<div class="mb-6 flex items-center gap-0">
				{#each [['1', 'filesystems.stepDevices'], ['2', 'filesystems.stepTiering'], ['3', 'filesystems.stepReview']] as [num, label], i}
					<div class="flex items-center">
						<div class="flex items-center gap-2">
							<div class="flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold
								{wizardStep > i + 1 ? 'bg-primary text-primary-foreground' :
								 wizardStep === i + 1 ? 'bg-primary text-primary-foreground' :
								 'bg-secondary text-muted-foreground'}">
								{num}
							</div>
							<span class="text-xs {wizardStep === i + 1 ? 'text-foreground font-medium' : 'text-muted-foreground'}">{i18n.t(label)}</span>
						</div>
						{#if i < 2}
							<div class="mx-3 h-px w-8 bg-border"></div>
						{/if}
					</div>
				{/each}
			</div>

			<!-- Step 1: Name + Devices -->
			{#if wizardStep === 1}
				<div class="mb-4">
					<Label for={sid('fs-name')}>{i18n.t('filesystems.name')}</Label>
					<Input id={sid('fs-name')} bind:value={newName} class="mt-1 max-w-xs" />
				</div>
				<div class="mb-4">
					<div class="mb-2 flex items-center justify-between gap-3">
						<Label>{i18n.t('filesystems.selectDevices')}</Label>
						<div class="flex items-center gap-4">
							<div class="flex items-center gap-2 text-xs text-muted-foreground">
								<span>{i18n.t('filesystems.needMoreDevices')}</span>
								<Button size="xs" onclick={() => goto('/disks')}>{i18n.t('nav.disks')}</Button>
							</div>
							<label class="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
								<input type="checkbox" bind:checked={showPartitions} class="h-3.5 w-3.5" />
								{i18n.t('filesystems.showPartitions')}
							</label>
						</div>
					</div>
					{#if availableDevices().length === 0}
						<p class="text-sm text-muted-foreground">{i18n.t('filesystems.noAvailableDevices')}</p>
						<Button size="sm" class="mt-2" onclick={() => goto('/disks')}>{i18n.t('nav.disks')}</Button>
					{:else}
						<div class="space-y-1.5">
							{#each availableDevices() as dev}
								{#if dev.dev_type === 'free'}
									{@const diskPath = dev.path.replace(':free', '')}
									{@const existingParts = devices.filter(d => d.dev_type === 'part' && d.path.startsWith(diskPath))}
									<div class="rounded-lg border border-border overflow-hidden">
										<label class="flex cursor-pointer flex-col gap-1 px-3 py-2 text-sm
											{selectedPaths.includes(dev.path) ? 'border-primary bg-primary/5' : 'hover:bg-secondary/50'}">
											<div class="flex items-center gap-3">
												<input type="checkbox" checked={selectedPaths.includes(dev.path)}
													onchange={() => toggleDevice(dev.path)} class="h-4 w-4 shrink-0" />
												<span class="font-mono text-xs shrink-0">{diskPath}</span>
												<span class="rounded bg-success/15 px-1.5 py-0.5 text-xs font-semibold uppercase text-success-foreground">{i18n.t('filesystems.freeSpace')}</span>
												<span class="text-muted-foreground">{formatBytes(dev.size_bytes)}</span>
												<span class="text-xs text-muted-foreground">{i18n.t('filesystems.newPartitionHint')}</span>
											</div>
											{#if dev.model || dev.vendor || dev.transport || dev.serial}
												<div class="ml-7 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
													{#if dev.model}<span>{dev.model}</span>{/if}
													{#if dev.vendor && dev.vendor !== dev.model}<span class="opacity-70">{dev.vendor}</span>{/if}
													{#if dev.transport}<span class="uppercase opacity-70">{dev.transport}</span>{/if}
													{#if dev.serial}<span class="font-mono opacity-70">{i18n.t('filesystems.serialShort', { serial: dev.serial })}</span>{/if}
												</div>
											{/if}
										</label>
										{#if existingParts.length > 0}
											<div class="border-t border-border bg-muted/20 px-3 py-1.5">
												{#each existingParts as part}
													<div class="flex items-center gap-2 text-xs text-muted-foreground py-0.5">
														<span class="font-mono">{part.path}</span>
														<span>{formatBytes(part.size_bytes)}</span>
														{#if part.mount_point}<span>{i18n.t('filesystems.mountedAt', { path: part.mount_point })}</span>{/if}
														{#if part.fs_type}<span class="font-mono">{part.fs_type}</span>{/if}
														<span class="italic">{i18n.t('filesystems.notTouched')}</span>
													</div>
												{/each}
											</div>
										{/if}
									</div>
								{:else}
									<label class="flex cursor-pointer flex-col gap-1 rounded-lg border border-border px-3 py-2 text-sm
										{selectedPaths.includes(dev.path) ? 'border-primary bg-primary/5' : 'hover:bg-secondary/50'}">
										<div class="flex items-center gap-3">
											<input type="checkbox" checked={selectedPaths.includes(dev.path)}
												onchange={() => toggleDevice(dev.path)} class="h-4 w-4 shrink-0" />
											<span class="font-mono text-xs shrink-0">{dev.path}</span>
											<span class="rounded px-1.5 py-0.5 text-xs font-semibold uppercase {classColor(dev.device_class)}">
												{dev.device_class}
											</span>
											<span class="text-muted-foreground">{formatBytes(dev.size_bytes)}</span>
											{#if diskNeedsPreparation(dev)}
												<span class="rounded border border-warning/40 px-1.5 py-0.5 text-xs text-warning-foreground">{i18n.t('filesystems.needsPreparationBadge')}</span>
											{:else if dev.fs_type}
												<span class="rounded border border-warning/40 px-1.5 py-0.5 text-xs text-warning-foreground">{i18n.t('filesystems.hasSignaturesBadge')}</span>
											{/if}
										</div>
										{#if dev.model || dev.vendor || dev.transport || dev.serial}
											<div class="ml-7 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
												{#if dev.model}<span>{dev.model}</span>{/if}
												{#if dev.vendor && dev.vendor !== dev.model}<span class="opacity-70">{dev.vendor}</span>{/if}
												{#if dev.transport}<span class="uppercase opacity-70">{dev.transport}</span>{/if}
												{#if dev.serial}<span class="font-mono opacity-70">{i18n.t('filesystems.serialShort', { serial: dev.serial })}</span>{/if}
											</div>
										{/if}
									</label>
								{/if}
							{/each}
						</div>
					{/if}
				</div>
				<div class="flex gap-2">
					<Button size="sm" onclick={wizardNext} disabled={!newName || selectedPaths.length === 0}>
						{i18n.t('filesystems.nextTiering')}
					</Button>
				</div>

			<!-- Step 2: Tiering Profile -->
			{:else if wizardStep === 2}
				{@const profiles = buildProfiles()}
				<div class="mb-4 space-y-3">
					{#each profiles as profile}
						<button
							disabled={!profile.available}
							onclick={() => { if (profile.available) wizardProfile = profile.id; }}
							class="w-full rounded-lg border-2 px-4 py-3 text-left transition-colors
								{!profile.available ? 'cursor-not-allowed border-border opacity-40' :
								 wizardProfile === profile.id ? 'border-primary bg-primary/5' :
								 'border-border hover:border-primary/50 hover:bg-secondary/30'}">
							<div class="flex items-center justify-between">
								<div class="flex items-center gap-2">
									<div class="h-4 w-4 rounded-full border-2 flex items-center justify-center
										{wizardProfile === profile.id && profile.available ? 'border-primary' : 'border-muted-foreground'}">
										{#if wizardProfile === profile.id && profile.available}
											<div class="h-2 w-2 rounded-full bg-primary"></div>
										{/if}
									</div>
									<span class="font-semibold text-sm">{profile.name}</span>
									{#if profile.recommended && profile.available}
										<span class="rounded bg-primary/20 px-1.5 py-0.5 text-xs font-semibold text-primary uppercase">{i18n.t('filesystems.recommended')}</span>
									{/if}
								</div>
							</div>
							<p class="mt-1 ml-6 text-xs text-muted-foreground">{profile.tagline}</p>
							{#if wizardProfile === profile.id && profile.available}
								<p class="mt-2 ml-6 text-xs text-foreground/80">{profile.description}</p>
								<!-- Tier diagram -->
								<div class="mt-3 ml-6">
									{#if profile.id === 'single'}
										<div class="flex flex-wrap gap-2">
											{#each selectedDeviceObjects() as dev}
												<div class="flex items-center gap-1.5 rounded border border-border px-2 py-1">
													<span class="rounded px-1 py-0.5 text-xs font-semibold uppercase {classColor(dev.device_class)}">{dev.device_class}</span>
													<span class="font-mono text-xs text-muted-foreground">{dev.path}</span>
												</div>
											{/each}
										</div>
									{:else if profile.id === 'write_cache'}
										<div class="flex items-start gap-6">
											<div>
												<div class="mb-1 text-xs text-muted-foreground uppercase tracking-wide">{i18n.t('filesystems.fastWritesMetadata')}</div>
												<div class="flex flex-col gap-1">
													{#each selectedDeviceObjects().filter(d => d.device_class !== 'hdd') as dev}
														<div class="flex items-center gap-1.5 rounded border border-info/50 bg-info/30 px-2 py-1">
															<span class="rounded px-1 py-0.5 text-xs font-semibold uppercase {classColor(dev.device_class)}">{dev.device_class}</span>
															<span class="font-mono text-xs text-muted-foreground">{dev.path}</span>
														</div>
													{/each}
												</div>
											</div>
											<div class="mt-4 text-muted-foreground">→</div>
											<div>
												<div class="mb-1 text-xs text-muted-foreground uppercase tracking-wide">{i18n.t('filesystems.slowColdData')}</div>
												<div class="flex flex-col gap-1">
													{#each selectedDeviceObjects().filter(d => d.device_class === 'hdd') as dev}
														<div class="flex items-center gap-1.5 rounded border border-warning/50 bg-warning/30 px-2 py-1">
															<span class="rounded px-1 py-0.5 text-xs font-semibold uppercase {classColor(dev.device_class)}">{dev.device_class}</span>
															<span class="font-mono text-xs text-muted-foreground">{dev.path}</span>
														</div>
													{/each}
												</div>
											</div>
										</div>
									{:else if profile.id === 'full_tiering'}
										<div class="flex items-start gap-4">
											{#each [['nvme', i18n.t('filesystems.writesMetadata'), 'border-chart-5/40 bg-chart-5/15'],
											         ['ssd', i18n.t('filesystems.readCache'), 'border-info/50 bg-info/30'],
											         ['hdd', i18n.t('filesystems.coldStorage'), 'border-warning/50 bg-warning/30']] as [cls, role, colors]}
												{@const devs = selectedDeviceObjects().filter(d => d.device_class === cls)}
												{#if devs.length > 0}
													<div>
														<div class="mb-1 text-xs text-muted-foreground uppercase tracking-wide">{role}</div>
														<div class="flex flex-col gap-1">
															{#each devs as dev}
																<div class="flex items-center gap-1.5 rounded border {colors} px-2 py-1">
																	<span class="rounded px-1 py-0.5 text-xs font-semibold uppercase {classColor(cls)}">{cls}</span>
																	<span class="font-mono text-xs text-muted-foreground">{dev.path}</span>
																</div>
															{/each}
														</div>
													</div>
												{/if}
											{/each}
										</div>
									{:else if profile.id === 'none'}
									<div class="flex flex-wrap gap-2">
										{#each selectedDeviceObjects() as dev}
											<div class="flex items-center gap-1.5 rounded border border-border px-2 py-1">
												<span class="rounded px-1 py-0.5 text-xs font-semibold uppercase {classColor(dev.device_class)}">{dev.device_class}</span>
												<span class="font-mono text-xs text-muted-foreground">{dev.path}</span>
											</div>
										{/each}
									</div>
								{:else if profile.id === 'manual'}
									<div class="space-y-3">
										<div>
											<div class="mb-1.5 text-xs uppercase tracking-wide text-muted-foreground">{i18n.t('filesystems.deviceLabels')}</div>
											<div class="space-y-1.5">
												{#each selectedDeviceObjects() as dev}
													<div class="flex items-center gap-2">
														<span class="rounded px-1 py-0.5 text-xs font-semibold uppercase {classColor(dev.device_class)}">{dev.device_class}</span>
														<span class="w-28 font-mono text-xs text-muted-foreground shrink-0">{dev.path}</span>
														<input
															type="text"
															value={manualLabels[dev.path] ?? ''}
															oninput={(e) => { manualLabels = { ...manualLabels, [dev.path]: (e.target as HTMLInputElement).value }; }}
															placeholder={i18n.t('filesystems.labelPlaceholder')}
															class="h-7 flex-1 rounded border border-input bg-transparent px-2 text-xs"
														/>
													</div>
												{/each}
											</div>
										</div>
										<div class="grid grid-cols-2 gap-2">
											<div>
												<div class="mb-1 text-xs uppercase tracking-wide text-muted-foreground">{i18n.t('filesystems.foregroundTarget')}</div>
												<input type="text" bind:value={manualFgTarget} placeholder={i18n.t('filesystems.labelOrEmpty')} class="h-7 w-full rounded border border-input bg-transparent px-2 text-xs" />
											</div>
											<div>
												<div class="mb-1 text-xs uppercase tracking-wide text-muted-foreground">{i18n.t('filesystems.metadataTarget')}</div>
												<input type="text" bind:value={manualMetaTarget} placeholder={i18n.t('filesystems.labelOrEmpty')} class="h-7 w-full rounded border border-input bg-transparent px-2 text-xs" />
											</div>
											<div>
												<div class="mb-1 text-xs uppercase tracking-wide text-muted-foreground">{i18n.t('filesystems.backgroundTarget')}</div>
												<input type="text" bind:value={manualBgTarget} placeholder={i18n.t('filesystems.labelOrEmpty')} class="h-7 w-full rounded border border-input bg-transparent px-2 text-xs" />
											</div>
											<div>
												<div class="mb-1 text-xs uppercase tracking-wide text-muted-foreground">{i18n.t('filesystems.promoteTarget')}</div>
												<input type="text" bind:value={manualPromoteTarget} placeholder={i18n.t('filesystems.labelOrEmpty')} class="h-7 w-full rounded border border-input bg-transparent px-2 text-xs" />
											</div>
										</div>
									</div>
								{/if}
								</div>
							{/if}
						</button>
					{/each}
				</div>
				<div class="flex gap-2">
					<Button variant="secondary" size="sm" onclick={() => wizardStep = 1}>← {i18n.t('common.back')}</Button>
					<Button size="sm" onclick={wizardNext}>{i18n.t('filesystems.nextReview')}</Button>
				</div>

			<!-- Step 3: Review + Options -->
			{:else if wizardStep === 3}
				{@const profile = activeProfile()}
				<div class="mb-5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
					<span class="text-muted-foreground">{i18n.t('filesystems.fieldName')}</span>
					<span class="font-mono">{newName}</span>
					<span class="text-muted-foreground">{i18n.t('filesystems.reviewDevices')}</span>
					<div class="flex flex-wrap gap-1.5">
						{#each selectedDeviceObjects() as dev}
							<span class="flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-xs">
								{#if dev.dev_type === 'free'}
									<span class="rounded bg-success/15 px-1 py-0.5 text-xs font-semibold uppercase text-success-foreground">{i18n.t('filesystems.free')}</span>
									<span class="font-mono">{dev.path.replace(':free', '')} {i18n.t('filesystems.newPartition')}</span>
								{:else}
									<span class="rounded px-1 py-0.5 text-xs font-semibold uppercase {classColor(dev.device_class)}">{dev.device_class}</span>
									<span class="font-mono">{dev.path}</span>
								{/if}
								{#if profile.device_labels[dev.path]}
									<span class="text-muted-foreground">→ {profile.device_labels[dev.path]}</span>
								{/if}
							</span>
						{/each}
					</div>
					<span class="text-muted-foreground">{i18n.t('filesystems.reviewTiering')}</span>
					<span>{profile.name}</span>
					{#if profile.foreground_target}
						<span class="text-muted-foreground">{i18n.t('filesystems.foregroundTarget')}</span><span>{profile.foreground_target}</span>
					{/if}
					{#if profile.metadata_target}
						<span class="text-muted-foreground">{i18n.t('filesystems.metadataTarget')}</span><span>{profile.metadata_target}</span>
					{/if}
					{#if profile.background_target}
						<span class="text-muted-foreground">{i18n.t('filesystems.backgroundTarget')}</span><span>{profile.background_target}</span>
					{/if}
					{#if profile.promote_target}
						<span class="text-muted-foreground">{i18n.t('filesystems.promoteTarget')}</span><span>{profile.promote_target}</span>
					{/if}
					</div>

				<div class="mb-5 grid grid-cols-2 gap-4">
					<div>
						<Label for={sid('replicas')}>{i18n.t('filesystems.replicas')}</Label>
						<select id={sid('replicas')} bind:value={replicas} disabled={selectedPaths.length <= 1 || erasureCode}
							class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
							{#if !erasureCode}
								<option value={1}>{i18n.t('filesystems.replicas1')}</option>
							{/if}
							<option value={2}>{erasureCode ? i18n.t('filesystems.replicas2Raid5') : i18n.t('filesystems.replicas2Mirrored')}</option>
							{#if selectedPaths.length >= 4 || !erasureCode}
								<option value={3}>{erasureCode ? i18n.t('filesystems.replicas3Raid6') : '3'}</option>
							{/if}
						</select>
						{#if selectedPaths.length <= 1}
							<span class="text-xs text-muted-foreground">{i18n.t('filesystems.requiresMultipleDevices')}</span>
						{:else if erasureCode}
							<span class="text-xs text-muted-foreground">{i18n.t('filesystems.setByErasureCoding')}</span>
						{/if}
					</div>
					<div>
						<Label for={sid('compression')}>{i18n.t('filesystems.compression')}</Label>
						<div class="mt-1 flex gap-2">
							<select id={sid('compression')} bind:value={compression}
								onchange={() => compressionLevel = ''}
								class="h-9 flex-1 rounded-md border border-input bg-transparent px-3 text-sm">
								<option value="">{i18n.t('filesystems.none')}</option>
								<option value="lz4">LZ4</option>
								<option value="zstd">Zstd</option>
								<option value="gzip">Gzip</option>
							</select>
							{#if compressionMaxLevel(compression) !== null}
								<input type="number" bind:value={compressionLevel}
									min="1" max={compressionMaxLevel(compression)}
									placeholder={i18n.t('filesystems.levelPlaceholder')}
									title={i18n.t('filesystems.levelTitle', { algo: compression, max: compressionMaxLevel(compression) ?? '' })}
									class="h-9 w-24 rounded-md border border-input bg-transparent px-3 text-sm" />
							{/if}
						</div>
					</div>
				</div>

				{#if selectedPaths.length >= 3}
				<div class="mb-5">
					<label class="flex cursor-pointer items-center gap-2 text-sm">
						<input type="checkbox" bind:checked={erasureCode} disabled={selectedPaths.length < 3} class="h-4 w-4" />
						<span class="font-medium">{i18n.t('filesystems.erasureCoding')}</span>
						{#if erasureCode}
							<span class="text-xs text-warning-foreground">{i18n.t('filesystems.ecLayout', { level: replicas === 2 ? 'RAID-5' : 'RAID-6', data: replicas, devices: selectedPaths.length })}</span>
						{:else}
							<span class="text-xs text-muted-foreground">{i18n.t('filesystems.ecHint')}</span>
						{/if}
					</label>
					{#if erasureCode}
						<p class="mt-1 ml-6 text-xs text-muted-foreground">{i18n.t('filesystems.ecExplain', { replicas, need: replicas + 1 })}</p>
						{#if selectedPaths.length < replicas + 1}
							<p class="mt-1 ml-6 text-xs text-destructive-foreground">{i18n.t('filesystems.ecNotEnough', { need: replicas + 1, level: replicas === 2 ? 'RAID-5' : 'RAID-6', have: selectedPaths.length })}</p>
						{/if}
					{/if}
				</div>
				{/if}

				{#if selectedPaths.length > 0}
					{@const rawTotal = selectedDeviceObjects().reduce(
						(sum, d) => sum + d.size_bytes,
						0
					)}
					{@const fsCapacity = Math.floor(rawTotal * BCACHEFS_FS_OVERHEAD)}
					{@const usable = estimateUsableBytes(
						fsCapacity,
						selectedPaths.length,
						replicas,
						erasureCode
					)}
					<div class="mb-5 rounded-lg border border-border bg-secondary/20 p-4 text-sm">
						<div class="mb-2 flex items-center gap-2">
							<span class="font-medium">{i18n.t('filesystems.storageEstimate')}</span>
							<span class="text-xs text-muted-foreground">{i18n.t('filesystems.approximate')}</span>
						</div>
						<div class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
							<span class="text-muted-foreground">{i18n.t('filesystems.rawSelected')}</span>
							<span class="font-mono">{i18n.t('filesystems.sizeAcrossDevices', { size: formatBytes(rawTotal), n: selectedPaths.length })}</span>
							<span class="text-muted-foreground">{i18n.t('filesystems.afterOverhead')}</span>
							<span class="font-mono">~{formatBytes(fsCapacity)} <span class="text-muted-foreground">{i18n.t('filesystems.overheadDetail')}</span></span>
							<span class="text-muted-foreground">{i18n.t('filesystems.layout')}</span>
							<span>
								{#if erasureCode}
									{i18n.t('filesystems.ecLayoutLine', { level: replicas === 2 ? 'RAID-5' : 'RAID-6', parity: replicas - 1 })}
								{:else if replicas === 1}
									{i18n.t('filesystems.noRedundancy')}
								{:else}
									{i18n.t('filesystems.mirror', { n: replicas })}
								{/if}
							</span>
							<span class="text-muted-foreground">{i18n.t('filesystems.estimatedUsable')}</span>
							<span class="font-mono font-semibold">~{formatBytes(usable)}</span>
						</div>
						<p class="mt-2 text-xs text-muted-foreground">
							{i18n.t('filesystems.estimateNote')}
						</p>
					</div>
				{/if}

				<!-- Encryption -->
				<div class="mb-5 rounded-lg border border-border p-4">
					<label class="flex cursor-pointer items-center gap-2 text-sm font-medium">
						<input type="checkbox" bind:checked={encryption} class="h-4 w-4" />
						{i18n.t('filesystems.encryptFilesystem')}
					</label>
					{#if encryption}
						<div class="mt-3 grid grid-cols-2 gap-4">
							<div>
								<Label for={sid('passphrase')}>{i18n.t('filesystems.passphrase')}</Label>
								<input id={sid('passphrase')} type="password" bind:value={passphrase}
									class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
									placeholder={i18n.t('filesystems.enterPassphrase')} />
							</div>
							<div>
								<Label for={sid('passphrase-confirm')}>{i18n.t('common.confirm')}</Label>
								<input id={sid('passphrase-confirm')} type="password" bind:value={passphraseConfirm}
									class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
									placeholder={i18n.t('filesystems.confirmPassphrase')} />
							</div>
						</div>
						{#if passphrase && passphraseConfirm && passphrase !== passphraseConfirm}
							<p class="mt-1 text-xs text-destructive-foreground">{i18n.t('filesystems.passphraseMismatch')}</p>
						{/if}
						<label class="mt-3 flex cursor-pointer items-center gap-2 text-sm">
							<input type="checkbox" bind:checked={storeKey} class="h-4 w-4" />
							{i18n.t('filesystems.storeKey')}
						</label>
						<p class="mt-1 text-xs text-muted-foreground">
							{#if storeKey}
								{i18n.t('filesystems.storeKeyOn')}
							{:else}
								{i18n.t('filesystems.storeKeyOff')}
							{/if}
						</p>
						<p class="mt-2 text-xs text-warning-foreground">{i18n.t('filesystems.passphraseWarning')}</p>
						{#if hostTpmAvailable && storeKey}
							<label class="mt-3 flex cursor-pointer items-center gap-2 text-sm">
								<input type="checkbox" bind:checked={bindToTpm} class="h-4 w-4" />
								{i18n.t('filesystems.sealToTpm')}
							</label>
							<p class="mt-1 text-xs text-muted-foreground">
								{#if bindToTpm}
									{i18n.t('filesystems.sealOn')}
								{:else}
									{i18n.t('filesystems.sealOff')}
								{/if}
							</p>
						{/if}
					{:else}
						<p class="mt-1 text-xs text-muted-foreground">{i18n.t('filesystems.notEncryptedNote')}</p>
					{/if}
				</div>

				<!-- Advanced format options -->
				<div class="mb-5">
					<button
						type="button"
						onclick={() => showCreateAdvanced = !showCreateAdvanced}
						class="flex items-center gap-1 text-sm font-medium text-muted-foreground hover:text-foreground"
					>
						<span class="inline-block w-3 text-xs">{showCreateAdvanced ? '▾' : '▸'}</span>
						{i18n.t('filesystems.advancedFormatOptions')} </button>
				{#if showCreateAdvanced}
					<p class="mt-2 text-xs text-warning-foreground">{i18n.t('filesystems.advancedWarning')}</p>
					<div class="mt-3 flex flex-wrap gap-4">
						<div class="flex-1 min-w-[140px]">
							<Label for={sid('version-upgrade')}>{i18n.t('filesystems.versionUpgrade')}</Label>
							<select id={sid('version-upgrade')} bind:value={versionUpgrade}
								class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
								<option value="">{i18n.t('filesystems.versionNone')}</option>
								<option value="compatible">{i18n.t('filesystems.versionCompatible')}</option>
								<option value="incompatible">{i18n.t('filesystems.versionIncompatible')}</option>
							</select>
						</div>
						<div class="flex-1 min-w-[140px]">
							<Label for={sid('data-checksum')}>{i18n.t('filesystems.dataChecksum')}</Label>
							<select id={sid('data-checksum')} bind:value={dataChecksum}
								class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
								<option value="">{i18n.t('filesystems.defaultCrc32c')}</option>
								<option value="crc32c">CRC32C</option>
								<option value="crc64">CRC64</option>
								<option value="xxhash">xxHash</option>
								<option value="none">{i18n.t('filesystems.none')}</option>
							</select>
						</div>
						<div class="flex-1 min-w-[140px]">
							<Label for={sid('meta-checksum')}>{i18n.t('filesystems.metadataChecksum')}</Label>
							<select id={sid('meta-checksum')} bind:value={metadataChecksum}
								class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
								<option value="">{i18n.t('filesystems.defaultCrc32c')}</option>
								<option value="crc32c">CRC32C</option>
								<option value="crc64">CRC64</option>
								<option value="xxhash">xxHash</option>
								<option value="none">{i18n.t('filesystems.none')}</option>
							</select>
						</div>
						<div class="flex-1 min-w-[140px]">
							<Label for={sid('bucket-size')}>{i18n.t('filesystems.bucketSize')}</Label>
							<select id={sid('bucket-size')} bind:value={bucketSize}
								class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
								<option value="">{i18n.t('filesystems.default')}</option>
								<option value="256k">256 KiB</option>
								<option value="512k">512 KiB</option>
								<option value="1M">1 MiB</option>
								<option value="2M">2 MiB</option>
							</select>
						</div>
						<div class="flex-1 min-w-[140px]">
							<Label for={sid('extent-max')}>{i18n.t('filesystems.maxEncodedExtent')}</Label>
							<select id={sid('extent-max')} bind:value={encodedExtentMax}
								class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
								<option value="">{i18n.t('filesystems.default')}</option>
								<option value="64k">64 KiB</option>
								<option value="128k">128 KiB</option>
								<option value="256k">256 KiB</option>
								<option value="512k">512 KiB</option>
							</select>
						</div>
					</div>
					<div class="mt-3 flex flex-wrap gap-4">
						<label class="flex cursor-pointer items-center gap-2 text-sm">
							<input type="checkbox" bind:checked={degraded} class="h-4 w-4" />
							{i18n.t('filesystems.degradedMode')}
						</label>
						<label class="flex cursor-pointer items-center gap-2 text-sm">
							<input type="checkbox" bind:checked={mountFsck} class="h-4 w-4" />
							{i18n.t('filesystems.fsckOnMount')}
						</label>
						<label class="flex cursor-pointer items-center gap-2 text-sm">
							<input type="checkbox" bind:checked={verbose} class="h-4 w-4" />
							{i18n.t('filesystems.verbose')} </label>
						<label class="flex cursor-pointer items-center gap-2 text-sm">
							<input type="checkbox" bind:checked={journalFlushDisabled} class="h-4 w-4" />
							{i18n.t('filesystems.disableJournalFlush')}
						</label>
					</div>
					<div class="mt-3 max-w-xs">
						<div>
							<Label class="text-xs">{i18n.t('filesystems.journalFlushDelay')}</Label>
							<Input type="number" bind:value={journalFlushDelay} placeholder="1000" class="mt-1 h-8 text-xs" />
						</div>
					</div>
					<p class="mt-2 text-xs text-muted-foreground">{i18n.t('filesystems.formatOptionsNote')}</p>
				{/if}
				</div>

				<div class="mb-5">
					<button
						type="button"
						onclick={() => showCreateCommands = !showCreateCommands}
						class="flex items-center gap-1 text-sm font-medium text-muted-foreground hover:text-foreground"
					>
						<span class="inline-block w-3 text-xs">{showCreateCommands ? '▾' : '▸'}</span>
						{i18n.t('filesystems.showCommands')}
					</button>
					{#if showCreateCommands}
						{#if selectedPaths.some(path => devices.some(dev => dev.path === path && diskNeedsPreparation(dev)))}
							<p class="mt-2 text-xs text-warning-foreground">{i18n.t('filesystems.prepareNotInPreview')}</p>
						{/if}
						<pre class="mt-2 rounded-md border border-border bg-black/40 p-3 text-xs font-mono text-muted-foreground overflow-x-auto whitespace-pre-wrap">{formatCommandLines(buildFormatCommand())}

{buildMountCommand().join(' ')}</pre>
					{/if}
				</div>

				<div class="flex gap-2">
					<Button variant="secondary" size="sm" onclick={() => wizardStep = 2}>← {i18n.t('common.back')}</Button>
					<Button size="sm" onclick={createFs} disabled={!canMutate || creating || (erasureCode && selectedPaths.length < replicas + 1) || (encryption && (!passphrase || passphrase !== passphraseConfirm))} title={mutateReason}>
						{creating ? i18n.t('filesystems.creating') : i18n.t('filesystems.create')}
					</Button>
				</div>
			{/if}
		</Dialog.Content>
	</Dialog.Root>
{/if}

{#if fsListError && !loading && (filesystems.length > 0 || unavailableFilesystems.length > 0)}
	<p class="mb-4 rounded-md border border-warning/50 bg-warning/20 px-3 py-2 text-sm text-warning-foreground" role="status">
		{i18n.t('filesystems.lastKnownState', { error: fsListError ?? '' })}
	</p>
{/if}

{#if loading}
	<p class="text-muted-foreground">{i18n.t('filesystems.loading')}</p>
{:else if fsListError && filesystems.length === 0 && unavailableFilesystems.length === 0}
	<div class="flex flex-col items-center justify-center py-12 text-center" role="status">
		<p class="text-muted-foreground">{i18n.t('filesystems.loadError', { error: fsListError ?? '' })}</p>
		<p class="mt-1 text-sm text-muted-foreground">{i18n.t('filesystems.systemBusyRetrying')}</p>
	</div>
{:else if filesystems.length === 0 && unavailableFilesystems.length === 0}
	<!-- First-run empty state: say what a filesystem is, why the operator wants
	     one, and offer the primary action instead of pointing at the toolbar. -->
	<Card class="mb-4">
		<CardContent class="py-8">
			<div class="mx-auto max-w-2xl text-center">
				<h2 class="text-base font-semibold">{i18n.t('onboarding.empty.filesystems.title')}</h2>
				<p class="mt-2 text-sm text-muted-foreground">{i18n.t('onboarding.empty.filesystems.body')}</p>
				<p class="mt-2 text-sm text-muted-foreground">{i18n.t('onboarding.empty.filesystems.hint')}</p>
				<Button class="mt-4" onclick={openWizard} disabled={!canMutate} title={mutateReason}>
					{i18n.t('onboarding.empty.filesystems.action')}
				</Button>
			</div>
		</CardContent>
	</Card>
{:else}
	{#each unavailableFilesystems as fs (fs.uuid)}
		<Card class="mb-4 border-destructive/40 bg-destructive/[0.03]">
			<CardContent class="pt-4">
				<div class="flex flex-wrap items-start justify-between gap-3">
					<div class="min-w-0">
						<div class="flex flex-wrap items-center gap-2">
							<strong class="text-lg">{fs.name}</strong>
							<Badge variant="destructive">{i18n.t('filesystems.unavailable')}</Badge>
						</div>
						<p class="mt-1 text-sm text-muted-foreground">{i18n.t('filesystems.unavailableNote')}</p>
					</div>
					<Button variant="destructive" size="xs" onclick={() => forgetFs(fs)} disabled={!canMutate} title={mutateReason}>{i18n.t('filesystems.forget')}</Button>
				</div>

				<dl class="mt-3 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
					<div class="min-w-0 sm:col-span-2">
						<dt class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{i18n.t('filesystems.uuid')}</dt>
						<dd class="mt-0.5 break-all font-mono text-xs">{fs.uuid}</dd>
					</div>
					<div class="min-w-0">
						<dt class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{i18n.t('filesystems.lastKnownMembers')}</dt>
						<dd class="mt-1">
							{#if fs.devices.length}
								<ul class="space-y-0.5">
									{#each fs.devices as path}
										<li class="break-all font-mono text-xs">{path}</li>
									{/each}
								</ul>
							{:else}
								<span class="text-xs text-muted-foreground">{i18n.t('filesystems.noPathsRecorded')}</span>
							{/if}
						</dd>
					</div>
					<div>
						<dt class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{i18n.t('filesystems.autoMountConfigured')}</dt>
						<dd class="mt-0.5">{fs.auto_mount ? i18n.t('filesystems.yes') : i18n.t('filesystems.no')}</dd>
					</div>
				</dl>

				{#if fs.last_mount_error?.message}
					<div class="mt-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm">
						<span class="font-medium text-destructive-foreground">{i18n.t('filesystems.lastMountFailure')}</span>
						<span class="ml-1">{fs.last_mount_error.message}</span>
					</div>
				{/if}
			</CardContent>
		</Card>
	{/each}

	{#if filesystems.length > 0}
		<section
			class="mb-4 rounded-xl border border-border/70 bg-card p-4 shadow-[var(--raised-shadow)]"
			data-storage-topology
			aria-labelledby="storage-topology-title"
		>
			<h3 id="storage-topology-title" class="text-sm font-semibold">{i18n.t('filesystems.topologyTitle')}</h3>
			<ul class="mt-2 space-y-2">
				{#each filesystems as fs (fs.uuid)}
					<li class="flex flex-wrap items-center gap-2 text-sm">
						<span class="rounded-md bg-secondary px-2 py-0.5 font-medium">{fs.name}</span>
						<span aria-hidden="true" class="text-muted-foreground">←</span>
						{#each fs.devices as dev (dev.path)}
							{@const health = diskHealth.find((d) => d.device === dev.path)}
							<span class="inline-flex items-center gap-1 rounded-md border border-border/70 px-2 py-0.5 text-xs">
								<span class="font-mono">{dev.path.replace('/dev/', '')}</span>
								{#if health}
									<span class={health.health_passed ? 'text-success-foreground' : 'text-destructive-foreground'}
										>{health.health_passed ? i18n.t('filesystems.topologyHealthy') : i18n.t('filesystems.topologyAttention')}</span
									>
								{/if}
							</span>
						{/each}
						{#if fs.mount_point}
							<span aria-hidden="true" class="text-muted-foreground">→</span>
							<span class="font-mono text-xs text-muted-foreground">{fs.mount_point}</span>
						{/if}
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	{#each filesystems as fs (fs.uuid)}
		<Card class="mb-4">
			<CardContent class="pt-4">
				<div class="flex flex-wrap items-center justify-between gap-4">
					<div class="flex cursor-pointer items-center gap-3" role="button" tabindex="0"
						onclick={() => expandedFs = expandedFs === fs.name ? null : fs.name}
						onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') expandedFs = expandedFs === fs.name ? null : fs.name; }}>
						<strong class="text-lg">{fs.name}</strong>
						<Badge variant={fs.mounted ? 'default' : 'destructive'}>
							{fs.mounted ? i18n.t('filesystems.mounted') : fs.options.locked ? i18n.t('filesystems.locked') : i18n.t('filesystems.unmounted')}
						</Badge>
						{#if fs.mounted && fs.mount_point}
							<span class="font-mono text-xs text-muted-foreground">{fs.mount_point}</span>
						{/if}
					</div>
					<div class="flex gap-2">
						<Button variant="secondary" size="xs" onclick={() => expandedFs = expandedFs === fs.name ? null : fs.name}>
							{expandedFs === fs.name ? i18n.t('filesystems.hideDetails') : i18n.t('common.details')}
						</Button>
						{#if fs.mounted}
							<Button variant="secondary" size="xs" onclick={() => openEditOptions(fs)}>
								{editOptionsFs === fs.name ? i18n.t('filesystems.hideOptions') : i18n.t('common.options')}
							</Button>
						{/if}
						{#if fs.options.encrypted && fs.options.locked}
							<Button variant="default" size="xs" onclick={() => doUnlock(fs.name)}>
								{i18n.t('filesystems.unlock')} </Button>
						{:else if fs.options.encrypted}
							<Button variant="secondary" size="xs" onclick={() => lockFs(fs)}>
								{i18n.t('filesystems.lock')} </Button>
						{/if}
						<Button variant="secondary" size="xs" onclick={() => toggleMount(fs)}
							disabled={mountingFs === fs.name || (fs.options.encrypted && fs.options.locked && !fs.mounted)}>
							{mountingFs === fs.name ? (fs.mounted ? i18n.t('filesystems.unmounting') : i18n.t('filesystems.mounting')) : (fs.mounted ? i18n.t('filesystems.unmount') : i18n.t('filesystems.mount'))}
						</Button>
						{#if fs.options.encrypted && fs.options.key_stored}
							<Button variant="secondary" size="xs" onclick={async () => {
								const key = await client.call<string>('fs.key.export', { name: fs.name });
								const blob = new Blob([key], { type: 'text/plain' });
								const a = document.createElement('a');
								a.href = URL.createObjectURL(blob);
								a.download = `${fs.name}.key`;
								a.click();
							}}>
								{i18n.t('filesystems.exportKey')} </Button>
						{/if}
						{#if fs.options.encrypted && tpmStatus[fs.name]?.tpm_available}
							{#if tpmStatus[fs.name].bound}
								<Button variant="secondary" size="xs" onclick={() => unbindTpm(fs)}>
									{i18n.t('filesystems.unbindTpm')} </Button>
							{:else}
								<Button
									variant="secondary"
									size="xs"
									onclick={() => bindTpm(fs)}
									disabled={!fs.options.key_stored}
									title={fs.options.key_stored
										? i18n.t('filesystems.bindToTpmTitle')
										: i18n.t('filesystems.bindToTpmNoKey')}>
									{i18n.t('filesystems.bindToTpm')} </Button>
							{/if}
						{/if}
						{#if fs.mounted}
							{@const sc = scrubStatuses[fs.name]}
							<Button
								variant="secondary"
								size="xs"
								onclick={() => startScrubInline(fs.name)}
								disabled={sc?.running}
								title={sc?.running
									? sc.started_at
										? i18n.t('filesystems.scrubRunningSinceTitle', { ago: humanAgo(sc.started_at) })
										: i18n.t('filesystems.scrubRunningTitle')
									: i18n.t('filesystems.scrubTitle')}
							>
								{sc?.running ? i18n.t('filesystems.scrubbing') : i18n.t('filesystems.scrub')}
							</Button>
						{/if}
						<Button variant="destructive" size="xs" onclick={() => destroyFs(fs.name)} disabled={!canMutate} title={mutateReason}>{i18n.t('filesystems.destroy')}</Button>
					</div>
				</div>

				{#if !fs.mounted && fs.last_mount_error}
					{@const e = fs.last_mount_error}
					<div class="mt-3 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm">
						<p class="font-medium text-destructive-foreground">{i18n.t('filesystems.lastMountFailed')}</p>
						<p class="mt-0.5 text-foreground">{e.message}</p>
						{#if e.missing_devices.length}
							<ul class="mt-1.5 list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
								{#each e.missing_devices as d}
									<li>
										<span class="font-mono">{d.path}</span>{#if d.member_index != null} · {i18n.t('filesystems.member', { index: d.member_index })}{/if}{#if d.label} · <span class="font-mono">{d.label}</span>{/if}
									</li>
								{/each}
							</ul>
						{/if}
						<div class="mt-2 flex flex-wrap items-center gap-2">
							{#if e.reason === 'missing_device'}
								<Button variant="default" size="xs" onclick={() => mountDegraded(fs)}
									disabled={mountingFs === fs.name}>
									{mountingFs === fs.name ? i18n.t('filesystems.mountingShort') : i18n.t('filesystems.mountDegraded')}
								</Button>
							{/if}
							{#if e.reason === 'needs_unlock' && fs.options.encrypted && fs.options.locked}
								<Button variant="default" size="xs" onclick={() => doUnlock(fs.name)}>{i18n.t('filesystems.unlock')}</Button>
							{/if}
							{#if e.reason === 'needs_check'}
								<Button variant="default" size="xs" onclick={() => startFsckInline(fs.name, false)}
									disabled={fsckStatuses[fs.name]?.running}>
									{fsckStatuses[fs.name]?.running ? i18n.t('filesystems.checking') : i18n.t('filesystems.runCheck')}
								</Button>
							{/if}
							<button type="button" class="text-xs text-muted-foreground underline underline-offset-2"
								onclick={() => rawErrShown = rawErrShown === fs.name ? null : fs.name}>
								{rawErrShown === fs.name ? i18n.t('filesystems.hideBcachefsOutput') : i18n.t('filesystems.showBcachefsOutput')}
							</button>
							<span class="ml-auto text-xs text-muted-foreground">{i18n.t('filesystems.attempted', { ago: humanAgo(e.attempted_at) })}</span>
						</div>
						{#if rawErrShown === fs.name}
							<pre class="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 text-xs font-mono">{e.raw}</pre>
						{/if}
					</div>
				{/if}

				{#if !fs.mounted}
					{@const fsck = fsckStatuses[fs.name]}
					{@const locked = fs.options.encrypted && fs.options.locked}
					<div class="mt-3 rounded-md border border-border p-3">
						<div class="flex flex-wrap items-center gap-2">
							<span class="text-xs font-medium">{i18n.t('filesystems.fsckTitle')}</span>
							<span class="text-xs {fsckChip(fsck).cls}">· {fsckChip(fsck).label}</span>
							{#if fsck?.running && fsck.progress_percent != null}
								<div class="ml-1 h-1.5 w-24 overflow-hidden rounded-full bg-secondary">
									<div class="h-full rounded-full bg-info" style="width: {fsck.progress_percent}%"></div>
								</div>
							{/if}
							<div class="ml-auto flex gap-2">
								<Button variant="secondary" size="xs"
									onclick={() => startFsckInline(fs.name, false)}
									disabled={fsck?.running || locked}
									title={locked ? i18n.t('filesystems.fsckLockedTitle') : i18n.t('filesystems.dryRunTitle')}>
									{fsck?.running && !fsck.repair ? i18n.t('filesystems.checking') : i18n.t('filesystems.dryRun')}
								</Button>
								<Button variant="secondary" size="xs"
									onclick={() => startFsckInline(fs.name, true)}
									disabled={fsck?.running || locked}
									title={locked ? i18n.t('filesystems.fsckLockedTitle') : i18n.t('filesystems.repairTitle')}>
									{fsck?.running && fsck.repair ? i18n.t('filesystems.repairing') : i18n.t('filesystems.runAndRepair')}
								</Button>
							</div>
						</div>
						{#if locked}
							<p class="mt-1 text-xs text-muted-foreground">{i18n.t('filesystems.lockedBeforeCheck')}</p>
						{/if}
						{#if fsck?.last_output}
							<button type="button" class="mt-2 text-xs text-muted-foreground underline underline-offset-2"
								onclick={() => fsckOutputShown = fsckOutputShown === fs.name ? null : fs.name}>
								{fsckOutputShown === fs.name ? i18n.t('filesystems.hideOutput') : i18n.t('filesystems.showOutput')}
							</button>
							{#if fsckOutputShown === fs.name}
								<pre class="mt-2 max-h-60 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 text-xs font-mono">{fsck.last_output}</pre>
							{/if}
						{/if}
					</div>
				{/if}

				{#if fs.total_bytes > 0}
					{@const fsReplicas = fs.options.data_replicas ?? 1}
					{@const fsEc = fs.options.erasure_code ?? false}
					{@const showUsable = fsReplicas > 1 || fsEc}
					{@const fsUsable = showUsable
						? estimateUsableBytes(fs.total_bytes, fs.devices.length, fsReplicas, fsEc)
						: fs.total_bytes}
					{@const deviceCount = fs.devices.length}
					{@const chip = scrubChip(scrubStatuses[fs.name])}
					{@const health = poolHealthBadge(fs)}
					<div class="mt-3">
						<div class="mb-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
							<Badge variant={health.variant}>{health.label}</Badge>
							<span>{i18n.t('filesystems.overviewFree')}: {formatBytes(fs.available_bytes)}</span>
						</div>
						<div class="mb-1 h-1.5 overflow-hidden rounded-full bg-secondary">
							<div class="h-full rounded-full bg-primary" style="width: {(fs.used_bytes / fs.total_bytes) * 100}%"></div>
						</div>
						<span class="text-xs text-muted-foreground">
							{formatBytes(fs.used_bytes)} / {formatBytes(fs.total_bytes)} ({formatPercent(fs.used_bytes, fs.total_bytes)})
							{#if showUsable} · <span title={i18n.t('filesystems.usableTitle')}>{i18n.t('filesystems.usable', { size: formatBytes(fsUsable) })}</span>{/if}
							· {i18n.t(deviceCount === 1 ? 'filesystems.deviceCountOne' : 'filesystems.deviceCountMany', { n: deviceCount })}
							{#if fsReplicas > 1} · {i18n.t('filesystems.replicaCount', { n: fsReplicas })}{/if}
							{#if fsEc} · <span title={i18n.t('filesystems.ecSuffixTitle', { replicas: fsReplicas, level: fsReplicas === 2 ? 'RAID-5' : 'RAID-6' })}>{i18n.t('filesystems.erasureCode')}</span>{/if}
							{#if fs.options.encrypted} · <span title={fs.options.locked ? i18n.t('filesystems.encryptedLockedTitle') : i18n.t('filesystems.encryptedTitle')}>{i18n.t('filesystems.encrypted')}{fs.options.locked ? i18n.t('filesystems.lockedSuffix') : ''}</span>{/if}
							{#if fs.options.encrypted && tpmStatus[fs.name]?.bound} · <span title={i18n.t('filesystems.tpmBoundTitle')}>{i18n.t('filesystems.tpmBound')}</span>{/if}
							{#if fs.options.compression} · {fs.options.compression}{/if}
							· <span class={chip.cls} title={chip.title}>{chip.label}</span>
						</span>
					</div>
				{/if}

				{#if editOptionsFs === fs.name}
				<div class="mt-4 border-t border-border pt-4">
					<h4 class="mb-4 text-xs uppercase tracking-wide text-muted-foreground">{i18n.t('filesystems.editOptions')}</h4>
					<div class="grid grid-cols-1 gap-5 sm:grid-cols-2">
						<!-- Compression -->
						<fieldset class="rounded-md border border-border p-3">
							<legend class="px-1.5 text-xs uppercase tracking-wide text-muted-foreground">{i18n.t('filesystems.compression')}</legend>
							<div class="grid grid-cols-2 gap-3">
								<div>
									<label for="edit-compression-{fs.name}" class="mb-1 block text-xs text-muted-foreground">{i18n.t('filesystems.foreground')}</label>
									<div class="flex gap-2">
										<select id="edit-compression-{fs.name}" bind:value={editCompression} onchange={() => editCompressionLevel = ''} class="h-8 flex-1 rounded-md border border-input bg-transparent px-2 text-sm">
											<option value="">{i18n.t('filesystems.none')}</option>
											<option value="lz4">LZ4</option>
											<option value="zstd">Zstd</option>
											<option value="gzip">Gzip</option>
										</select>
										{#if compressionMaxLevel(editCompression) !== null}
											<input type="number" bind:value={editCompressionLevel} min="1" max={compressionMaxLevel(editCompression)} placeholder={i18n.t('filesystems.levelShortPlaceholder')} title={i18n.t('filesystems.levelTitleShort', { algo: editCompression, max: compressionMaxLevel(editCompression) ?? '' })} class="h-8 w-16 rounded-md border border-input bg-transparent px-2 text-sm" />
										{/if}
									</div>
								</div>
								<div>
									<label for="edit-bg-compression-{fs.name}" class="mb-1 block text-xs text-muted-foreground">{i18n.t('filesystems.background')}</label>
									<div class="flex gap-2">
										<select id="edit-bg-compression-{fs.name}" bind:value={editBgCompression} onchange={() => editBgCompressionLevel = ''} class="h-8 flex-1 rounded-md border border-input bg-transparent px-2 text-sm">
											<option value="">{i18n.t('filesystems.none')}</option>
											<option value="lz4">LZ4</option>
											<option value="zstd">Zstd</option>
											<option value="gzip">Gzip</option>
										</select>
										{#if compressionMaxLevel(editBgCompression) !== null}
											<input type="number" bind:value={editBgCompressionLevel} min="1" max={compressionMaxLevel(editBgCompression)} placeholder={i18n.t('filesystems.levelShortPlaceholder')} title={i18n.t('filesystems.levelTitleShort', { algo: editBgCompression, max: compressionMaxLevel(editBgCompression) ?? '' })} class="h-8 w-16 rounded-md border border-input bg-transparent px-2 text-sm" />
										{/if}
									</div>
								</div>
							</div>
						</fieldset>
						<!-- Data Protection (basic) -->
						<fieldset class="rounded-md border border-border p-3">
							<legend class="px-1.5 text-xs uppercase tracking-wide text-muted-foreground">{i18n.t('filesystems.dataProtection')}</legend>
							<div>
								<label for="edit-data-replicas-{fs.name}" class="mb-1 block text-xs text-muted-foreground">{i18n.t('filesystems.dataReplicas')}</label>
								<input id="edit-data-replicas-{fs.name}" type="number" min="1" max="4" bind:value={editDataReplicas} class="h-8 w-32 rounded-md border border-input bg-transparent px-2 text-sm" />
							</div>
							<label class="mt-3 flex cursor-pointer items-center gap-2 text-sm">
								<input id="edit-erasure-{fs.name}" type="checkbox" bind:checked={editErasureCode} class="h-4 w-4" />
								<span class="text-xs">{i18n.t('filesystems.erasureCodingShort')}</span>
							</label>
						</fieldset>
						<!-- Data Targets (#434): route each data class to a device-label tier -->
						<fieldset class="rounded-md border border-border p-3 sm:col-span-2">
							<legend class="px-1.5 text-xs uppercase tracking-wide text-muted-foreground">{i18n.t('filesystems.dataTargets')}</legend>
							{#if targetOptions(fs).length === 0}
								<p class="text-xs text-muted-foreground">{i18n.t('filesystems.noLabelsBefore')}<span class="font-mono">ssd.fast</span>{i18n.t('filesystems.noLabelsMiddle')}<span class="font-mono">hdd.bulk</span>{i18n.t('filesystems.noLabelsAfter')}</p>
							{:else}
								{@const targets = targetOptions(fs)}
								{#snippet targetOpts()}
									<option value="">{i18n.t('filesystems.noneTarget')}</option>
									{#each targets as t}<option value={t.value}>{t.value}{t.group ? i18n.t('filesystems.groupSuffix', { n: t.count }) : ''}</option>{/each}
								{/snippet}
								<div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
									<div>
										<label for="edit-fg-target-{fs.name}" class="mb-1 block text-xs text-muted-foreground">{i18n.t('filesystems.foreground')}</label>
										<select id="edit-fg-target-{fs.name}" bind:value={editForegroundTarget} class="h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm">
											{@render targetOpts()}
										</select>
									</div>
									<div>
										<label for="edit-bg-target-{fs.name}" class="mb-1 block text-xs text-muted-foreground">{i18n.t('filesystems.background')}</label>
										<select id="edit-bg-target-{fs.name}" bind:value={editBackgroundTarget} class="h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm">
											{@render targetOpts()}
										</select>
									</div>
									<div>
										<label for="edit-meta-target-{fs.name}" class="mb-1 block text-xs text-muted-foreground">{i18n.t('filesystems.metadata')}</label>
										<select id="edit-meta-target-{fs.name}" bind:value={editMetadataTarget} class="h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm">
											{@render targetOpts()}
										</select>
									</div>
									<div>
										<label for="edit-promote-target-{fs.name}" class="mb-1 block text-xs text-muted-foreground">{i18n.t('filesystems.promote')}</label>
										<select id="edit-promote-target-{fs.name}" bind:value={editPromoteTarget} class="h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm">
											{@render targetOpts()}
										</select>
									</div>
								</div>
								<p class="mt-1.5 text-xs text-muted-foreground">{i18n.t('filesystems.targetsNoteBefore')}<strong>{i18n.t('filesystems.targetsNoteGroup')}</strong>{i18n.t('filesystems.targetsNoteMiddle')}<span class="font-mono">hdd</span>{i18n.t('filesystems.targetsNoteAfter')}</p>
							{/if}
						</fieldset>
					</div>

					<!-- Advanced options — bcachefs tuning knobs most users won't touch -->
					<div class="mt-4">
						<button
							type="button"
							onclick={() => showEditAdvanced = !showEditAdvanced}
							class="flex items-center gap-1 text-sm font-medium text-muted-foreground hover:text-foreground"
						>
							<span class="inline-block w-3 text-xs">{showEditAdvanced ? '▾' : '▸'}</span>
							{i18n.t('filesystems.advancedOptions')} </button>
						{#if showEditAdvanced}
							<div class="mt-3 grid grid-cols-1 gap-5 sm:grid-cols-2">
								<!-- Checksums + Metadata Replicas -->
								<fieldset class="rounded-md border border-border p-3">
									<legend class="px-1.5 text-xs uppercase tracking-wide text-muted-foreground">{i18n.t('filesystems.checksumsMetadata')}</legend>
									<div>
										<label for="edit-meta-replicas-{fs.name}" class="mb-1 block text-xs text-muted-foreground">{i18n.t('filesystems.metadataReplicas')}</label>
										<input id="edit-meta-replicas-{fs.name}" type="number" min="1" max="4" bind:value={editMetadataReplicas} class="h-8 w-32 rounded-md border border-input bg-transparent px-2 text-sm" />
									</div>
									<div class="mt-3 grid grid-cols-2 gap-3">
										<div>
											<label for="edit-data-checksum-{fs.name}" class="mb-1 block text-xs text-muted-foreground">{i18n.t('filesystems.dataChecksum')}</label>
											<select id="edit-data-checksum-{fs.name}" bind:value={editDataChecksum} class="h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm">
												<option value="none">{i18n.t('filesystems.none')}</option>
												<option value="crc32c">CRC32C</option>
												<option value="crc64">CRC64</option>
												<option value="xxhash">xxHash</option>
											</select>
										</div>
										<div>
											<label for="edit-meta-checksum-{fs.name}" class="mb-1 block text-xs text-muted-foreground">{i18n.t('filesystems.metadataChecksum')}</label>
											<select id="edit-meta-checksum-{fs.name}" bind:value={editMetadataChecksum} class="h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm">
												<option value="none">{i18n.t('filesystems.none')}</option>
												<option value="crc32c">CRC32C</option>
												<option value="crc64">CRC64</option>
												<option value="xxhash">xxHash</option>
											</select>
										</div>
									</div>
								</fieldset>
								<!-- Background Mover -->
								<fieldset class="rounded-md border border-border p-3">
									<legend class="px-1.5 text-xs uppercase tracking-wide text-muted-foreground">{i18n.t('filesystems.backgroundMover')}</legend>
									<div class="grid grid-cols-2 gap-3">
										<div>
											<label for="edit-move-ios-{fs.name}" class="mb-1 block text-xs text-muted-foreground">{i18n.t('filesystems.iosInFlight')}</label>
											<input id="edit-move-ios-{fs.name}" type="number" min="1" max="256" bind:value={editMoveIos} class="h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm" />
										</div>
										<div>
											<label for="edit-move-bytes-{fs.name}" class="mb-1 block text-xs text-muted-foreground">{i18n.t('filesystems.bytesInFlight')}</label>
											<input id="edit-move-bytes-{fs.name}" type="text" placeholder={i18n.t('filesystems.bytesInFlightPlaceholder')} bind:value={editMoveBytes} class="h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm" />
										</div>
									</div>
								</fieldset>
								<!-- Mount Options -->
								<fieldset class="rounded-md border border-border p-3 sm:col-span-2">
									<legend class="px-1.5 text-xs uppercase tracking-wide text-muted-foreground">{i18n.t('filesystems.mountOptions')}</legend>
									<div>
										<label for="edit-vu-{fs.name}" class="mb-1 block text-xs text-muted-foreground">{i18n.t('filesystems.versionUpgrade')}</label>
										<select id="edit-vu-{fs.name}" bind:value={editVersionUpgrade} class="h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm">
											<option value="">{i18n.t('filesystems.none')}</option>
											<option value="compatible">{i18n.t('filesystems.versionCompatible')}</option>
											<option value="incompatible">{i18n.t('filesystems.versionIncompatibleShort')}</option>
										</select>
									</div>
									<div class="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5">
										<label class="flex cursor-pointer items-center gap-2">
											<input type="checkbox" bind:checked={editDegraded} class="h-3.5 w-3.5" />
											<span class="text-xs">{i18n.t('filesystems.degradedMode')}</span>
										</label>
										<label class="flex cursor-pointer items-center gap-2">
											<input type="checkbox" bind:checked={editFsck} class="h-3.5 w-3.5" />
											<span class="text-xs">{i18n.t('filesystems.fsckOnMount')}</span>
										</label>
										<label class="flex cursor-pointer items-center gap-2">
											<input type="checkbox" bind:checked={editVerbose} class="h-3.5 w-3.5" />
											<span class="text-xs">{i18n.t('filesystems.verbose')}</span>
										</label>
										<label class="flex cursor-pointer items-center gap-2">
											<input type="checkbox" bind:checked={editJournalFlushDisabled} class="h-3.5 w-3.5" />
											<span class="text-xs">{i18n.t('filesystems.disableJournalFlush')}</span>
										</label>
									</div>
									<div class="mt-2 max-w-xs">
										<div>
											<Label class="text-xs">{i18n.t('filesystems.journalFlushDelay')}</Label>
											<Input type="number" bind:value={editJournalFlushDelay} placeholder="1000" class="mt-0.5 h-7 text-xs" />
										</div>
									</div>
									<p class="mt-1.5 text-xs text-muted-foreground">{i18n.t('filesystems.remountNote')}</p>
								</fieldset>
							</div>
						{/if}
					</div>

					<div class="mt-4 flex gap-2">
						<Button size="xs" onclick={() => saveOptions(fs.name)}>{i18n.t('common.save')}</Button>
						<Button variant="secondary" size="xs" onclick={() => editOptionsFs = null}>{i18n.t('common.cancel')}</Button>
					</div>
				</div>
			{/if}

				{#if expandedFs === fs.name}
					<div class="mt-4 border-t border-border pt-4">
						<div class="mb-4 grid grid-cols-1 gap-6 lg:grid-cols-2">
							<!-- Properties -->
							<div class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-xs self-start">
								<span class="text-muted-foreground">{i18n.t('filesystems.replicas')}</span>
								<span>{fs.options.data_replicas ?? 1}</span>
								<span class="text-muted-foreground">{i18n.t('filesystems.checksum')}</span>
								<span>{fs.options.data_checksum ?? '—'}</span>
								<span class="text-muted-foreground">{i18n.t('filesystems.compression')}</span>
								<span>{fs.options.compression ?? 'none'}{#if fs.options.background_compression} / bg: {fs.options.background_compression}{/if}</span>
								<span class="text-muted-foreground">{i18n.t('filesystems.erasureCodeLabel')}</span>
								<span>{fs.options.erasure_code ? i18n.t('filesystems.enabled') : i18n.t('filesystems.no')}</span>
								<span class="text-muted-foreground">{i18n.t('filesystems.encryptedLabel')}</span>
								<span>
									{#if fs.options.encrypted}
										Yes
										{#if fs.options.locked}
											<Badge variant="destructive" class="ml-1 text-xs">{i18n.t('filesystems.locked')}</Badge>
										{:else}
											<Badge variant="default" class="ml-1 text-xs">{i18n.t('filesystems.unlocked')}</Badge>
										{/if}
										{#if fs.options.key_stored}
											<Badge variant="secondary" class="ml-1 text-xs">{i18n.t('filesystems.autoUnlock')}</Badge>
										{/if}
									{:else}
										No
									{/if}
								</span>
								{#if fs.options.error_action}
									<span class="text-muted-foreground">{i18n.t('filesystems.errorAction')}</span>
									<span>{fs.options.error_action}</span>
								{/if}
								{#if fs.options.journal_flush_delay}
									<span class="text-muted-foreground">{i18n.t('filesystems.journalFlushDelayLabel')}</span>
									<span>{fs.options.journal_flush_delay} µs</span>
								{/if}
							</div>

							<!-- Targets -->
							<div class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-xs self-start">
								<span class="text-xs font-medium uppercase tracking-wide text-muted-foreground col-span-2 mb-1">{i18n.t('filesystems.dataTargets')}</span>
								<span class="text-muted-foreground">{i18n.t('filesystems.foreground')}</span>
								<span>{fs.options.foreground_target ?? '—'}</span>
								<span class="text-muted-foreground">{i18n.t('filesystems.background')}</span>
								<span>{fs.options.background_target ?? '—'}</span>
								<span class="text-muted-foreground">{i18n.t('filesystems.metadata')}</span>
								<span>{fs.options.metadata_target ?? '—'}</span>
								<span class="text-muted-foreground">{i18n.t('filesystems.promote')}</span>
								<span>{fs.options.promote_target ?? '—'}</span>
							</div>
						</div>

						<div class="mb-1 flex justify-end">
							<details class="relative text-xs">
								<summary class="cursor-pointer list-none rounded border border-border px-2 py-0.5 text-muted-foreground hover:bg-secondary">{i18n.t('filesystems.columns')}</summary>
								<div class="absolute right-0 z-10 mt-1 w-40 rounded-md border border-border bg-popover p-2 shadow-md">
									{#each DEVICE_COLUMNS as col}
										<label class="flex cursor-pointer items-center gap-2 py-0.5">
											<input type="checkbox" checked={colOn(col.id)} onchange={() => toggleCol(col.id)} class="h-3.5 w-3.5" />
											<span>{colLabel(col.id)}</span>
										</label>
									{/each}
								</div>
							</details>
						</div>
						<table class="w-full text-sm">
							<thead>
								<tr>
									<SortTh label={i18n.t('filesystems.colDevice')} active={devSortKey === 'path'} dir={devSortDir} thClass="p-2" onclick={() => toggleDevSort('path')} />
									<SortTh label={i18n.t('filesystems.colLabel')} active={devSortKey === 'label'} dir={devSortDir} thClass="p-2" onclick={() => toggleDevSort('label')} />
									<SortTh label={i18n.t('filesystems.colState')} active={devSortKey === 'state'} dir={devSortDir} thClass="p-2" onclick={() => toggleDevSort('state')} />
									{#if colOn('slot')}<SortTh label={i18n.t('filesystems.colSlot')} active={devSortKey === 'slot'} dir={devSortDir} thClass="p-2" onclick={() => toggleDevSort('slot')} />{/if}
									{#if colOn('uuid')}<SortTh label={i18n.t('filesystems.colUuid')} active={devSortKey === 'uuid'} dir={devSortDir} thClass="p-2" onclick={() => toggleDevSort('uuid')} />{/if}
									{#if colOn('size')}<SortTh label={i18n.t('filesystems.colSize')} active={devSortKey === 'size'} dir={devSortDir} thClass="p-2" onclick={() => toggleDevSort('size')} />{/if}
									{#if colOn('type')}<SortTh label={i18n.t('filesystems.colType')} active={devSortKey === 'type'} dir={devSortDir} thClass="p-2" onclick={() => toggleDevSort('type')} />{/if}
									{#if colOn('rotational')}<SortTh label={i18n.t('filesystems.colRotational')} active={devSortKey === 'rotational'} dir={devSortDir} thClass="p-2" onclick={() => toggleDevSort('rotational')} />{/if}
									{#if colOn('model')}<SortTh label={i18n.t('filesystems.colModel')} active={devSortKey === 'model'} dir={devSortDir} thClass="p-2" onclick={() => toggleDevSort('model')} />{/if}
									{#if colOn('serial')}<SortTh label={i18n.t('filesystems.colSerial')} active={devSortKey === 'serial'} dir={devSortDir} thClass="p-2" onclick={() => toggleDevSort('serial')} />{/if}
									{#if colOn('clean')}<SortTh label={i18n.t('filesystems.colClean')} active={devSortKey === 'clean'} dir={devSortDir} thClass="p-2" onclick={() => toggleDevSort('clean')} />{/if}
									{#if colOn('read_err')}<SortTh label={i18n.t('filesystems.colReadErr')} active={devSortKey === 'read_err'} dir={devSortDir} thClass="p-2" onclick={() => toggleDevSort('read_err')} />{/if}
									{#if colOn('write_err')}<SortTh label={i18n.t('filesystems.colWriteErr')} active={devSortKey === 'write_err'} dir={devSortDir} thClass="p-2" onclick={() => toggleDevSort('write_err')} />{/if}
									{#if colOn('csum_err')}<SortTh label={i18n.t('filesystems.colCsumErr')} active={devSortKey === 'csum_err'} dir={devSortDir} thClass="p-2" onclick={() => toggleDevSort('csum_err')} />{/if}
									{#if colOn('data_allowed')}<SortTh label={i18n.t('filesystems.colDataAllowedTitle')} active={devSortKey === 'data_allowed'} dir={devSortDir} thClass="p-2" onclick={() => toggleDevSort('data_allowed')} />{/if}
									{#if colOn('has_data')}<SortTh label={i18n.t('filesystems.colHasDataTitle')} active={devSortKey === 'has_data'} dir={devSortDir} thClass="p-2" onclick={() => toggleDevSort('has_data')} />{/if}
									<th class="p-2 text-left text-xs uppercase text-muted-foreground w-px whitespace-nowrap">{i18n.t('filesystems.colActions')}</th>
								</tr>
							</thead>
							<tbody>
								{#each sortedDevices(fs.devices) as dev (dev.path)}
									<tr class="border-b border-border">
										<td class="p-2 font-mono text-xs">
											{dev.path}
											{#if dev.durability !== null && dev.durability !== undefined && dev.durability !== 1}
												<span class="ml-1 rounded bg-secondary px-1 py-0.5 text-xs text-muted-foreground">durability={dev.durability}</span>
											{/if}
											{#if dev.discard}
												<span class="ml-1 rounded bg-secondary px-1 py-0.5 text-xs text-muted-foreground">discard</span>
											{/if}
										</td>
										<td class="p-2 text-xs">
										{#if fs.mounted && !dev.missing && editingLabel === `${fs.name}|${dev.path}`}
											<!-- svelte-ignore a11y_autofocus -->
											<input
												class="w-28 rounded border border-input bg-background px-1.5 py-0.5 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-ring"
												bind:value={editLabelValue}
												onblur={() => saveDeviceLabel(fs.name, dev.path)}
												onkeydown={(e) => { if (e.key === 'Enter') saveDeviceLabel(fs.name, dev.path); if (e.key === 'Escape') editingLabel = null; }}
												autofocus
											/>
										{:else}
											<button
												class="group inline-flex items-center gap-1 rounded px-1 py-0.5 text-left hover:bg-secondary {dev.label ? '' : 'text-muted-foreground'} {fs.mounted ? 'cursor-text' : 'cursor-default'}"
												onclick={() => { if (fs.mounted && !dev.missing) startEditLabel(fs.name, dev); }}
												title={fs.mounted ? i18n.t('filesystems.editLabelTitle') : ''}
											>
												<span>{dev.label ?? '—'}</span>
												{#if fs.mounted}
													<Pencil size={11} class="shrink-0 text-muted-foreground transition-colors group-hover:text-muted-foreground" />
												{/if}
											</button>
										{/if}
									</td>
										<td class="p-2">
											{#if dev.missing}
												<span class="rounded bg-destructive/15 px-2 py-0.5 text-xs font-semibold text-destructive-foreground" title={i18n.t('filesystems.missingTitle')}>{i18n.t('filesystems.missing')}</span>
											{:else if dev.state !== null}
												{@const ds = devDisplayState(dev)}
												<span class="rounded px-2 py-0.5 text-xs font-semibold {stateColor(ds)}">
													{ds}
												</span>
											{:else}
												<span class="text-muted-foreground">—</span>
											{/if}
										</td>
										{#if colOn('slot')}
											<td class="p-2 font-mono text-xs text-muted-foreground">{dev.member_index ?? '—'}</td>
										{/if}
										{#if colOn('uuid')}
											<td class="p-2 font-mono text-xs text-muted-foreground" title={dev.uuid ?? ''}>{dev.uuid ? dev.uuid.slice(0, 8) : '—'}</td>
										{/if}
										{#if colOn('size')}
											{@const blk = deviceBlock(dev.path)}
											<td class="p-2 font-mono text-xs text-muted-foreground">{blk ? formatBytes(blk.size_bytes) : '—'}</td>
										{/if}
										{#if colOn('type')}
											{@const blk = deviceBlock(dev.path)}
											<td class="p-2 text-xs text-muted-foreground uppercase">{blk?.device_class ?? '—'}</td>
										{/if}
										{#if colOn('rotational')}
											{@const blk = deviceBlock(dev.path)}
											{@const mismatch = dev.rotational === true && blk != null && !blk.rotational}
											<td class="p-2 text-xs">
												{#if dev.rotational == null}
													<span class="text-muted-foreground">—</span>
												{:else if mismatch}
													<span class="text-warning-foreground" title={i18n.t('filesystems.hwMismatchTitle')}>{i18n.t('filesystems.rotationalYesWarn')}</span>
												{:else}
													<span class="text-muted-foreground">{dev.rotational ? i18n.t('filesystems.rotationalYes') : i18n.t('filesystems.rotationalNo')}</span>
												{/if}
											</td>
										{/if}
										{#if colOn('model')}
											{@const blk = deviceBlock(dev.path)}
											<td class="p-2 text-xs text-muted-foreground">{blk?.model ?? '—'}</td>
										{/if}
										{#if colOn('serial')}
											{@const blk = deviceBlock(dev.path)}
											<td class="p-2 font-mono text-xs text-muted-foreground">{blk?.serial ?? '—'}</td>
										{/if}
										{#if colOn('clean')}
											{@const errTotal = devErrorTotal(dev)}
											<td class="p-2 text-xs">
												{#if errTotal === null}
													<span class="text-muted-foreground">—</span>
												{:else if errTotal === 0}
													<span class="text-success-foreground" title={i18n.t('filesystems.cleanTitle')}>✓</span>
												{:else}
													<span class="text-destructive-foreground" title={i18n.t('filesystems.errBreakdownTitle', { read: dev.read_errors ?? 0, write: dev.write_errors ?? 0, csum: dev.checksum_errors ?? 0 })}>{errTotal} ✗</span>
												{/if}
											</td>
										{/if}
										{#if colOn('read_err')}
											<td class="p-2 font-mono text-xs {dev.read_errors ? 'text-destructive-foreground' : 'text-muted-foreground'}">{dev.read_errors ?? '—'}</td>
										{/if}
										{#if colOn('write_err')}
											<td class="p-2 font-mono text-xs {dev.write_errors ? 'text-destructive-foreground' : 'text-muted-foreground'}">{dev.write_errors ?? '—'}</td>
										{/if}
										{#if colOn('csum_err')}
											<td class="p-2 font-mono text-xs {dev.checksum_errors ? 'text-destructive-foreground' : 'text-muted-foreground'}">{dev.checksum_errors ?? '—'}</td>
										{/if}
										{#if colOn('data_allowed')}
											<td class="p-2 font-mono text-xs text-muted-foreground">{dev.data_allowed ?? '—'}</td>
										{/if}
										{#if colOn('has_data')}
											<td class="p-2 font-mono text-xs text-muted-foreground">{dev.has_data ?? '—'}</td>
										{/if}
										<td class="p-2 w-px whitespace-nowrap">
											<div class="flex gap-1.5 items-center">
											{#if fs.mounted && dev.missing}
												{@const reattach = reattachPath(fs, dev)}
												{@const busy = !!busyDevices[dev.path] || (reattach != null && !!busyDevices[reattach])}
												{#if reattach}
													<Button size="xs" disabled={busy} onclick={() => onlineDevice(fs.name, reattach)} title={i18n.t('filesystems.reattachTitle', { path: reattach })}>{i18n.t('filesystems.bringOnline')}</Button>
												{:else}
													<span class="text-xs italic text-muted-foreground" title={i18n.t('filesystems.diskNotDetectedTitle')}>{i18n.t('filesystems.diskNotDetected')}</span>
												{/if}
												{#if runningRemoval(fs.name, String(dev.member_index))}
													<span class="text-xs text-muted-foreground">{i18n.t('filesystems.removing')}</span>
												{:else}
													<Button variant="destructive" size="xs" disabled={busy} onclick={() => removeMissingDevice(fs.name, dev)}>{i18n.t('filesystems.removeForce')}</Button>
												{/if}
											{:else if fs.mounted}
												{@const ds = devDisplayState(dev)}
												{@const busy = !!busyDevices[dev.path]}
												{#if runningRemoval(fs.name, dev.path)}
													<span class="text-xs text-muted-foreground">{i18n.t('filesystems.removing')}</span>
												{:else if ds === 'evacuating'}
													<Button variant="destructive" size="xs" disabled={busy} onclick={() => removeDevice(fs.name, dev.path)}>{i18n.t('filesystems.remove')}</Button>
												{:else}
													{#if ds === 'rw'}
														<Button variant="secondary" size="xs" disabled={busy} onclick={() => setDeviceState(fs.name, dev.path, 'ro')}>{i18n.t('filesystems.setRo')}</Button>
														<Button variant="secondary" size="xs" disabled={busy} onclick={() => offlineDevice(fs.name, dev.path)}>{i18n.t('filesystems.offline')}</Button>
													{:else if ds === 'ro'}
														<Button variant="secondary" size="xs" disabled={busy} onclick={() => setDeviceState(fs.name, dev.path, 'rw')}>{i18n.t('filesystems.setRw')}</Button>
													{/if}
													<Button variant="secondary" size="xs" disabled={busy} onclick={() => evacuateDevice(fs.name, dev.path)}>{i18n.t('filesystems.evacuate')}</Button>
													<Button variant="destructive" size="xs" disabled={busy} onclick={() => removeDevice(fs.name, dev.path)}>{i18n.t('filesystems.remove')}</Button>
												{/if}
											{/if}
											</div>
										</td>
									</tr>
								{/each}
							</tbody>
						</table>

						{#each removalNotices(fs.name) as job (job.id)}
							<div class="mt-2 flex flex-wrap items-start justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm">
								<div class="min-w-0">
									<div class="font-medium">
										{job.state === 'refused'
											? job.forced
												? i18n.t('filesystems.refusedForceRemove', { target: job.target })
												: i18n.t('filesystems.refusedRemove', { target: job.target })
											: i18n.t('filesystems.removeFailed', { target: job.target })}
									</div>
									{#if job.error}
										<pre class="mt-1 whitespace-pre-wrap break-words font-mono text-xs text-muted-foreground">{job.error}</pre>
									{/if}
								</div>
								<div class="flex shrink-0 gap-1.5">
									{#if job.state === 'refused' && !job.forced && fs.devices.some((d) => d.path === job.target && !d.missing)}
										<Button variant="destructive" size="xs" disabled={!!busyDevices[job.target]} onclick={() => forceRemoveDevice(fs.name, job)}>{i18n.t('filesystems.forceRemove')}</Button>
									{/if}
									<Button variant="secondary" size="xs" onclick={() => (dismissedRemovals[job.id] = true)}>{i18n.t('common.dismiss')}</Button>
								</div>
							</div>
						{/each}

						{#if fs.mounted}
							{#if addDeviceFs === fs.name}
								<!--
									EXPAND is a modal wizard too (R2.1-04): adding a member to a
									live pool changes its redundancy, so it gets the same focus
									trap and the same "read it before you act" treatment as
									create. Inline, a scroll hid it and the pool below it moved.
								-->
								<Dialog.Root
									open={true}
									onOpenChange={(next) => { if (!next) { addDeviceFs = null; addDevicePath = ''; addDeviceLabel = ''; } }}
								>
									<Dialog.Content data-storage-expand class="max-w-lg">
										<Dialog.Header>
											<Dialog.Title>{i18n.t('filesystems.addDevice')}</Dialog.Title>
											<Dialog.Description>{i18n.t('filesystems.addDeviceHint')}</Dialog.Description>
										</Dialog.Header>
										<div class="mb-2 flex items-center justify-end">
											<label class="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
												<input type="checkbox" bind:checked={showAddPartitions} class="h-3.5 w-3.5" />
												{i18n.t('filesystems.showPartitions')}
											</label>
										</div>
									{#if availableDevicesForAdd().length === 0}
										<p class="text-sm text-muted-foreground">{i18n.t('filesystems.noDevicesWipeBefore')}<Button size="xs" onclick={() => goto('/disks')}>{i18n.t('nav.disks')}</Button></p>
									{:else}
										{#each availableDevicesForAdd() as dev}
											{@const smart = smartFor(dev.path)}
											{@const kind = addCandidateKind(dev, fs)}
											{@const selectable = kind === 'plain' || kind === 'foreign'}
											<label class="flex items-start gap-2 rounded-md border border-border/50 p-2 text-sm {selectable ? 'cursor-pointer hover:bg-secondary/40' : ''} {addDevicePath === dev.path ? 'border-primary bg-primary/5' : ''}">
												<input type="radio" name="add-device" value={dev.path} bind:group={addDevicePath} disabled={!selectable} class="mt-0.5 h-4 w-4 shrink-0" />
												<span class="min-w-0 flex-1">
													<span class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
														<span class="font-mono">{dev.path}</span>
														<span class="text-muted-foreground">{formatBytes(dev.size_bytes)}</span>
														<span class="rounded bg-secondary px-1 py-0.5 text-xs uppercase text-muted-foreground">{dev.device_class}</span>
														{#if dev.dev_type === 'part'}<span class="rounded bg-secondary px-1 py-0.5 text-xs text-muted-foreground">{i18n.t('filesystems.part')}</span>{/if}
														{#if kind === 'offline_member'}
															<span class="rounded bg-info/15 px-1.5 py-0.5 text-xs text-info-foreground" title={i18n.t('filesystems.offlineMemberTitle')}>{i18n.t('filesystems.offlineMember')}</span>
														{:else if kind === 'former_member'}
															<span class="rounded bg-warning/15 px-1.5 py-0.5 text-xs text-warning-foreground" title={i18n.t('filesystems.formerMemberTitle')}>{i18n.t('filesystems.formerMember')}</span>
														{:else if dev.fs_type}
															<span class="rounded bg-warning/15 px-1 py-0.5 text-xs text-warning-foreground" title={i18n.t('filesystems.hasFilesystemTitle')}>{dev.fs_type}</span>
														{/if}
													</span>
													<span class="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
														{#if dev.model}<span class="font-mono">{dev.model}</span>{/if}
														{#if dev.serial}<span class="font-mono">SN {dev.serial}</span>{/if}
														{#if smart}
															<span class="font-medium {smart.health_passed ? 'text-success-foreground' : 'text-destructive-foreground'}" title={i18n.t('filesystems.smartHealthTitle')}>{smart.health_passed ? i18n.t('filesystems.smartHealthOk') : i18n.t('filesystems.smartHealth', { status: smart.smart_status })}</span>
															{#if smart.power_on_hours != null}<span title={i18n.t('filesystems.powerOnHoursTitle')}>{i18n.t('filesystems.powerOnHoursValue', { n: formatNumber(smart.power_on_hours) })}</span>{/if}
															{#if smart.temperature_c != null}<span title={i18n.t('filesystems.temperatureTitle')}>{i18n.t('filesystems.temperatureValue', { temp: smart.temperature_c })}</span>{/if}
														{:else}
															<span class="italic" title={i18n.t('filesystems.noSmartTitle')}>{i18n.t('filesystems.noSmart')}</span>
														{/if}
													</span>
												</span>
												{#if kind === 'offline_member'}
													<Button size="xs" class="shrink-0" disabled={!!busyDevices[dev.path]} onclick={() => onlineDevice(fs.name, dev.path)}>{i18n.t('filesystems.bringOnline')}</Button>
												{/if}
											</label>
										{/each}
									{/if}
									{#if addDevicePath}
										<div class="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
											<div>
												<Label for={sid('add-dev-label')}>{i18n.t('filesystems.labelOptional')}</Label>
												<Input id={sid('add-dev-label')} bind:value={addDeviceLabel} placeholder={i18n.t('filesystems.labelExamplePlaceholder')} class="mt-1" />
												<p class="mt-1 text-xs text-muted-foreground">{i18n.t('filesystems.labelTieringNote')}</p>
											</div>
											<div>
												<Label for={sid('add-dev-durability')}>{i18n.t('filesystems.durability')}</Label>
												<select id={sid('add-dev-durability')} bind:value={addDeviceDurability} class="mt-1 h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm">
													<option value="1">{i18n.t('filesystems.durabilityNormal')}</option>
													<option value="0">{i18n.t('filesystems.durabilityCache')}</option>
													<option value="2">{i18n.t('filesystems.durabilityRaid')}</option>
												</select>
												<p class="mt-1 text-xs text-muted-foreground">{i18n.t('filesystems.durabilityNote')}</p>
											</div>
										</div>
									{/if}
									<div class="mt-2 flex items-center gap-2">
										<Button size="xs" onclick={() => addDevice(fs.name)} disabled={!addDevicePath || !!busyDevices[addDevicePath]}>{i18n.t('filesystems.add')}</Button>
										<Button variant="secondary" size="xs" onclick={() => { addDeviceFs = null; addDevicePath = ''; addDeviceLabel = ''; }}>{i18n.t('common.cancel')}</Button>
										{#if availableDevicesForAdd().length > 0}
											<span class="ml-auto text-xs text-muted-foreground">{i18n.t('filesystems.needWipeFirst')}</span>
											<Button size="xs" variant="secondary" onclick={() => goto('/disks')}>{i18n.t('nav.disks')}</Button>
										{/if}
									</div>
									</Dialog.Content>
								</Dialog.Root>
							{:else}
								<Button variant="secondary" size="xs" class="mt-3" onclick={() => addDeviceFs = fs.name}>{i18n.t('filesystems.addDeviceAction')}</Button>
							{/if}
						{/if}
					</div>
				{/if}
			</CardContent>
		</Card>
	{/each}
{/if}

{/if}
<!-- end pageTab === 'manage' -->
<!-- The unlock modal that used to live here is now a global imperative
     dialog mounted once in the root layout (see UnlockFsDialog.svelte).
     The Apps and VMs pages call into the same dialog via `unlockFs(name)`
     when their locked-FS badge is clicked. -->
