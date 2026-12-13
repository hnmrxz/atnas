<script lang="ts">
	/**
	 * The ATNAS backup centre — ONE implementation, two hosts (DESKTOP.md R2
	 * C4/C8).
	 *
	 * It runs as the `/backups` route through the thin adapter in
	 * `routes/backups/+page.svelte`, and inside a desktop window whose
	 * `WindowFrame` provides the `AppHostContext`. The route adapter owns the
	 * only URL read (`?create=config`); this view never reads
	 * `window.location.search`, so a window cannot inherit a stale deep link.
	 *
	 * What the desktop change adds, without touching the engine:
	 *
	 *   - a JOB BOARD sourced from the engine's own registry
	 *     (`backup.jobs.list`), so several jobs are visible at once, each with
	 *     its own state/progress/next run/verification verdict;
	 *   - a run-history timeline and a restore-point timeline, both built from
	 *     data the page already fetched (`last_run`, jobs, snapshots);
	 *   - a restore-progress floating window that can be minimised or hidden
	 *     while the ENGINE job keeps running — the panel has no cancel path
	 *     because the engine has no `backup.cancel`/`backup.jobs.cancel` RPC at
	 *     all (checked in `registry/methods.rs` and `router/backup.rs`);
	 *   - failure diagnosis that shows the engine's message verbatim plus an
	 *     explicit Retry action.
	 *
	 * The rule that matters: a window close/minimise tears down THIS view and
	 * its timers only. The job is a tokio task owned by the engine's
	 * `JobRegistry` (one-hour retention), and the next mount re-reads it with
	 * `backup.jobs.list`. Polling here is gated on `active && !document.hidden`
	 * (C8); the engine is never told to stop.
	 */
	import { getContext, onMount, onDestroy, untrack } from 'svelte';
	import { getClient } from '$lib/client';
	import { withToast } from '$lib/toast.svelte';
	import { confirm } from '$lib/confirm.svelte';
	import { requiredFieldCls } from '$lib/utils';
	import { formatBytes, formatDateTime } from '$lib/format';
	import type { BackupProfile, BackupSnapshot, BackupStatus, BackupJob, BackupScheduleEntry, SecretsStatus, Subvolume, Filesystem, SecureBootReadinessReport, BackupVerification, BackupVerificationRecord, BackupVerifyStatus } from '$lib/types';
	import { verificationBadge, latestVerification, verificationDetailRows, verificationOutcomeLabelKey, isFailureOutcome } from '$lib/backupVerify';
	import {
		browseLabel,
		browseRowDetail,
		browseRows,
		browseTrail,
		browseUp,
		destinationProblem,
		filesLink,
		isRestoreActive,
		isSelected,
		restoreItemBadgeVariant,
		restoreItemLabelKey,
		restorePercent,
		restoreStateLabelKey,
		restoreTargets,
		selectionCollides,
		selectionCount,
		toggleSelection,
		type BackupBrowseRow,
		type BackupListing,
		type BackupRestoreReport,
		type BackupRestoreStatus
	} from '$lib/backup-restore';
	import {
		activeRestoreJob,
		backupPollingAllowed,
		diagnoseFailure,
		historyTimeline,
		isActiveJob,
		jobKindLabelKey,
		jobPercent,
		jobRetryKind,
		jobStateLabelKey,
		restorePoints,
		restoreRequestPayload,
		selectiveRestoreRequest,
		shouldPollJobs,
		sortJobs,
		wholeRestoreRequest,
		type HistoryEntry,
		type RestoreRequest,
		type RetryKind
	} from '$lib/backups-view-state';
	import {
		APP_HOST_CONTEXT,
		routeHost,
		type AppHostContext,
		type AppInitial
	} from '$lib/components/desktop/context';
	import { Button } from '$lib/components/ui/button';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { Badge } from '$lib/components/ui/badge';
	import * as Dialog from '$lib/components/ui/dialog';
	import PathPicker from '$lib/components/PathPicker.svelte';
	import { CORE_RECOVERY_SOURCES, RECOVERY_BACKUP_CHANGED_EVENT, SECURE_BOOT_RECOVERY_SOURCE } from '$lib/recoveryBackup';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Z } from '$lib/z';
	import {
		Activity,
		ChevronDown,
		ChevronUp,
		Eye,
		EyeOff,
		FolderOpen,
		History as HistoryIcon,
		Minus,
		RotateCcw,
		Archive,
		X
	} from '@lucide/svelte';

	/**
	 * The three inputs a host may give this view. `host` is what a desktop
	 * window provides through props (and through `APP_HOST_CONTEXT`); `initial`
	 * is what the route adapter passes; `openCreate` is the route-only
	 * `?create=config` deep link, ignored in window mode because a window's
	 * parameters come from `openWindow()`, not from the browser tab.
	 */
	let {
		host = undefined,
		initial = undefined,
		openCreate = false
	}: {
		host?: AppHostContext;
		initial?: AppInitial;
		openCreate?: boolean;
	} = $props();

	const client = getClient();

	// ── Host or route (C4) ────────────────────────────────────────────────
	// `getContext` returning undefined IS route mode: there is no second flag.
	const contextHost = getContext<AppHostContext | undefined>(APP_HOST_CONTEXT);
	const mountedHost = untrack(() => host ?? contextHost);
	const initialParams = untrack(() => (mountedHost ? mountedHost.initial : initial) ?? {});
	const hostCtx: AppHostContext = mountedHost ?? routeHost({ initial: initialParams });
	/** C8: the polling gate's first half. Route mode is always active. */
	const active = $derived(hostCtx.active);
	/** The deep link is a ROUTE concept; a window must not inherit the tab's query. */
	const createFromRoute = untrack(() => (mountedHost ? false : openCreate));

	let profiles: BackupProfile[] = $state([]);
	let loading = $state(true);
	let showCreate = $state(false);
	let isAdmin = $state(false);
	let canOperateBackups = $state(false);
	let secureBootKeysAvailable = $state(false);
	const recoverySources = $derived([
		...CORE_RECOVERY_SOURCES,
		...(secureBootKeysAvailable
			? [SECURE_BOOT_RECOVERY_SOURCE]
			: []),
	]);
	let backupStatus: BackupStatus | null = $state(null);
	let scheduleEntries: Record<string, BackupScheduleEntry> = $state({});
	let viewRunLogProfile: BackupProfile | null = $state(null);
	let runLogOutput = $state('');
	let runLogLoading = $state(false);
	let runLogPoll: ReturnType<typeof setTimeout> | null = null;
	/** True when the run-log refresh was owed but the C8 gate refused it. */
	let runLogPollDeferred = false;
	let runLogRequest = 0;
	let backupStateRequest = 0;
	/** False once this surface is destroyed; in-flight replies are discarded. */
	let viewAlive = true;
	/** Loaded once on mount from backup.secrets_status — drives the
	 * small status pill near the page header. `null` means the
	 * status hasn't been fetched yet (briefly during initial load) or
	 * the call failed entirely. */
	let secretsStatus: SecretsStatus | null = $state(null);

	// ── Engine job registry: the ONE source of truth for running work ─────
	// `backup.jobs.list` reads the engine's in-process `JobRegistry`. The work
	// is a tokio task owned by the long-lived BackupService; closing or
	// minimising this window only destroys the view and its timers. There is no
	// backup.cancel / backup.jobs.cancel RPC in the engine, so no UI path here
	// can cancel a job — not even accidentally.
	let engineJobs: BackupJob[] = $state([]);
	const activeJobs: Record<string, BackupJob> = $derived.by(() => {
		const map: Record<string, BackupJob> = {};
		for (const job of engineJobs) if (isActiveJob(job)) map[job.profile_id] = job;
		return map;
	});
	const jobCardsView = $derived(sortJobs(engineJobs));
	/** Jobs whose terminal transition was already surfaced (toast/refresh once). */
	const notifiedJobIds = new Set<string>();

	let jobPoll: ReturnType<typeof setTimeout> | null = null;
	let statePoll: ReturnType<typeof setTimeout> | null = null;
	let jobsPollDeferred = false;
	let statePollDeferred = false;
	/** Mirrors `document.visibilityState === 'hidden'` reactively (C8). */
	let documentHidden = $state(false);

	const JOB_POLL_MS = 2_000;
	const STATE_POLL_MS = 15_000;

	/** Snapshots per profile: restore-point timeline and per-row counts. */
	let snapshotsByProfile: Record<string, BackupSnapshot[]> = $state({});
	const restorePointsView = $derived(restorePoints(profiles, snapshotsByProfile));
	const snapshotCounts: Record<string, number> = $derived.by(() => {
		const counts: Record<string, number> = {};
		for (const [profileId, list] of Object.entries(snapshotsByProfile)) {
			counts[profileId] = list.length;
		}
		return counts;
	});
	const historyView: HistoryEntry[] = $derived(historyTimeline(profiles, engineJobs));
	let historyLimit = $state(8);
	let restorePointLimit = $state(6);

	type SchedulePreset = 'hourly' | 'daily' | 'weekly' | 'custom';

	// Create form
	let newName = $state('');
	let newSources = $state('');
	/** Has Create been clicked at least once on this open form? Gates
	 * the amber required-field decoration so the form opens clean. */
	let createTried = $state(false);
	let newTargetType: 'local' | 's3' | 'sftp' | 'rest' | 'b2' = $state('local');
	let newLocalPath = $state('');
	let newS3Endpoint = $state(''); let newS3Region = $state(''); let newS3Bucket = $state(''); let newS3Key = $state(''); let newS3Secret = $state('');
	let newSftpHost = $state(''); let newSftpUser = $state(''); let newSftpPath = $state(''); let newSftpPort = $state('');
	let newRestUrl = $state(''); let newRestUser = $state(''); let newRestPassword = $state('');
	let newB2Bucket = $state(''); let newB2BucketId = $state(''); let newB2Id = $state(''); let newB2Key = $state('');
	/** PEM CA cert text the operator wants this profile to trust on top
	 * of the system roots. Shown only for network targets — the local
	 * backend doesn't speak TLS, so the field is irrelevant there. */
	let newTrustedCacert = $state('');
	let newPassword = $state('');
	let newSchedule = $state('0 3 * * *');
	let newKeepLast = $state('7');
	let newKeepDaily = $state('7');
	let newKeepWeekly = $state('4');
	let newKeepMonthly = $state('6');
	let newKeepYearly = $state('2');

	// Source picker data
	let subvolumes: Subvolume[] = $state([]);
	let filesystems: Filesystem[] = $state([]);
	let selectedSources: Set<string> = $state(new Set());
	let schedulePreset: SchedulePreset = $state('daily');

	// Whether the host-path picker dialog is open for the create form
	// (true) or the edit form (the profile id whose modal is showing).
	let createPickerOpen = $state(false);
	let editPickerOpen = $state(false);

	/** Reset every create-form field to its declared default. Previously
	 * the post-create handler only cleared name/sources/password, so
	 * target credentials (S3 keys, SFTP host, B2 secret, …) and the
	 * retention spec leaked between successive profile creations. One
	 * source of truth here keeps the declared defaults and the reset
	 * in sync. */
	function resetCreateForm() {
		newName = '';
		newSources = '';
		createTried = false;
		newTargetType = 'local';
		newLocalPath = '';
		newS3Endpoint = '';
		newS3Region = '';
		newS3Bucket = '';
		newS3Key = '';
		newS3Secret = '';
		newSftpHost = '';
		newSftpUser = '';
		newSftpPath = '';
		newSftpPort = '';
		newRestUrl = '';
		newRestUser = '';
		newRestPassword = '';
		newB2Bucket = '';
		newB2BucketId = '';
		newB2Id = '';
		newB2Key = '';
		newTrustedCacert = '';
		newPassword = '';
		newSchedule = '0 3 * * *';
		newKeepLast = '7';
		newKeepDaily = '7';
		newKeepWeekly = '4';
		newKeepMonthly = '6';
		newKeepYearly = '2';
		selectedSources = new Set();
		schedulePreset = 'daily';
	}

	async function loadSourceData() {
		try {
			[subvolumes, filesystems] = await Promise.all([
				client.call<Subvolume[]>('subvolume.list'),
				client.call<Filesystem[]>('fs.list'),
			]);
		} catch { /* ignore */ }
	}

	async function loadRecoveryContext() {
		try {
			const identity = await client.call<{ role: string; scoped: boolean }>('auth.me');
			isAdmin = identity.role === 'admin' && !identity.scoped;
			canOperateBackups = !identity.scoped && (identity.role === 'admin' || identity.role === 'operator');
		} catch {
			isAdmin = false;
			canOperateBackups = false;
			return;
		}
		if (!isAdmin) return;
		try {
			const readiness = await client.call<SecureBootReadinessReport>('system.secure_boot.readiness');
			secureBootKeysAvailable = readiness.sbctl_keys_already_generated;
		} catch { /* Secure Boot is optional. */ }
	}

	function toggleSource(path: string) {
		const s = new Set(selectedSources);
		if (s.has(path)) s.delete(path); else s.add(path);
		selectedSources = s;
		// Preserve any typed-in or browse-added paths that aren't part
		// of a checkbox row, so toggling a checkbox doesn't wipe them.
		const knownPaths = new Set<string>([
			...recoverySources.map(source => source.path),
			...filesystems.filter(f => f.mounted).map(f => `/fs/${f.name}`),
			...subvolumes.map(sv => `/fs/${sv.filesystem}/${sv.name}`),
		]);
		const extras = newSources
			.split(',')
			.map(p => p.trim())
			.filter(Boolean)
			.filter(p => !knownPaths.has(p) && !s.has(p));
		newSources = [...s, ...extras].join(', ');
	}

	/** Append a path to a comma-separated string, skipping if it's
	 * already present (compared with leading/trailing whitespace
	 * trimmed). */
	function appendPath(current: string, path: string): string {
		const parts = current.split(',').map(s => s.trim()).filter(Boolean);
		if (parts.includes(path)) return current;
		parts.push(path);
		return parts.join(', ');
	}

	/** Reverse of {@link applySchedulePreset}: figure out which preset
	 * chip should be highlighted for an existing cron string. Any
	 * non-canonical expression (including empty / "manual only")
	 * falls into Custom so the textarea stays visible and the
	 * operator can keep editing. */
	function derivePreset(cron: string): SchedulePreset {
		switch (cron.trim()) {
			case '0 * * * *': return 'hourly';
			case '0 3 * * *': return 'daily';
			case '0 2 * * 0': return 'weekly';
			default: return 'custom';
		}
	}

	function applySchedulePreset(preset: SchedulePreset) {
		schedulePreset = preset;
		switch (preset) {
			case 'hourly': newSchedule = '0 * * * *'; break;
			case 'daily': newSchedule = '0 3 * * *'; break;
			case 'weekly': newSchedule = '0 2 * * 0'; break;
			case 'custom': newSchedule = ''; break;
		}
	}

	function applyEditSchedulePreset(preset: SchedulePreset) {
		editSchedulePreset = preset;
		switch (preset) {
			case 'hourly': editSchedule = '0 * * * *'; break;
			case 'daily': editSchedule = '0 3 * * *'; break;
			case 'weekly': editSchedule = '0 2 * * 0'; break;
			// Custom keeps whatever cron the operator already had —
			// switching TO custom shouldn't clobber a working cron
			// string just because the operator clicked the chip.
			case 'custom': break;
		}
	}

	// Edit — target type + per-variant fields are siblings to the
	// create-form state. Distinct prefix so a wholesale rename to
	// shared helpers stays possible later if create + edit converge.
	let editId: string | null = $state(null);
	let editName = $state('');
	let editSources = $state('');
	let editSchedule = $state('');
	let editPassword = $state('');
	let editSchedulePreset: SchedulePreset = $state('custom');
	let editKeepLast = $state('');
	let editKeepDaily = $state('');
	let editKeepWeekly = $state('');
	let editKeepMonthly = $state('');
	let editKeepYearly = $state('');
	/**
	 * Write-protection input, in days from now. Empty means "leave whatever the
	 * profile already has" — which is also the only way to keep an active lock,
	 * because the engine rejects an update that does not push it forward.
	 */
	let editImmutableDays = $state('');
	let editTargetType: 'local' | 's3' | 'sftp' | 'rest' | 'b2' = $state('local');
	let editLocalPath = $state('');
	let editS3Endpoint = $state(''); let editS3Region = $state(''); let editS3Bucket = $state(''); let editS3Key = $state(''); let editS3Secret = $state('');
	let editSftpHost = $state(''); let editSftpUser = $state(''); let editSftpPath = $state(''); let editSftpPort = $state('');
	let editRestUrl = $state(''); let editRestUser = $state(''); let editRestPassword = $state('');
	let editB2Bucket = $state(''); let editB2BucketId = $state(''); let editB2Id = $state(''); let editB2Key = $state('');
	let editTrustedCacert = $state('');
	/** Snapshot of the target shape at startEdit time, used to detect
	 * "operator changed the destination" so we can warn + reset
	 * repo_initialized. Computed by running the fields through
	 * `buildEditedTarget()` immediately after they're populated, so
	 * the comparison at save time is self-consistent: a save with no
	 * changes produces byte-identical JSON. Comparing against
	 * `JSON.stringify(p.target)` directly was wrong — the server
	 * shape includes redacted secret fields (`secret_key: "***"`,
	 * `account_key: "***"`) that `buildEditedTarget` omits when the
	 * operator hasn't typed a new secret, so every save fired the
	 * "Change backup target?" modal for S3/B2 profiles, and the
	 * Svelte 5 $state proxy made the comparison drift for local
	 * profiles too. */
	let editOriginalTargetJson = '';

	function startEdit(p: BackupProfile) {
		editId = p.id;
		editName = p.name;
		editSources = p.sources.join(', ');
		editSchedule = p.schedule ?? '';
		editSchedulePreset = derivePreset(editSchedule);
		// p.password comes back redacted as "***" or null; leave the
		// field empty and treat "operator typed nothing" as "keep
		// existing" at save time. Same applies to S3 / B2 secrets.
		editPassword = '';
		editKeepLast = (p.retention.keep_last ?? '').toString();
		editKeepDaily = (p.retention.keep_daily ?? '').toString();
		editKeepWeekly = (p.retention.keep_weekly ?? '').toString();
		editKeepMonthly = (p.retention.keep_monthly ?? '').toString();
		editKeepYearly = (p.retention.keep_yearly ?? '').toString();
		editImmutableDays = '';
		// Populate target-type fields from the existing target. Anything
		// secret comes back as "***" or null; leave it blank.
		editTargetType = p.target.type;
		editLocalPath = '';
		editS3Endpoint = ''; editS3Region = ''; editS3Bucket = ''; editS3Key = ''; editS3Secret = '';
		editSftpHost = ''; editSftpUser = ''; editSftpPath = ''; editSftpPort = '';
		editRestUrl = ''; editRestUser = ''; editRestPassword = '';
		editB2Bucket = ''; editB2BucketId = ''; editB2Id = ''; editB2Key = '';
		// Round-trip the existing CA cert PEM (engine sends it back
		// in cleartext — it's a public certificate, not a secret).
		editTrustedCacert = p.trusted_cacert ?? '';
		switch (p.target.type) {
			case 'local':
				editLocalPath = p.target.path;
				break;
			case 's3':
				editS3Endpoint = p.target.endpoint;
				editS3Region = p.target.region ?? '';
				editS3Bucket = p.target.bucket;
				editS3Key = p.target.access_key;
				break;
			case 'sftp':
				editSftpHost = p.target.host;
				editSftpUser = p.target.user;
				editSftpPath = p.target.path;
				editSftpPort = (p.target.port ?? '').toString();
				break;
			case 'rest':
				editRestUrl = p.target.url;
				editRestUser = p.target.username ?? '';
				break;
			case 'b2':
				editB2Bucket = p.target.bucket;
				editB2BucketId = p.target.bucket_id ?? '';
				editB2Id = p.target.account_id;
				break;
		}
		// Snapshot through buildEditedTarget so the save-time diff is
		// against the same shape the save would re-produce — not
		// against the server's redacted-secret-included shape.
		editOriginalTargetJson = JSON.stringify(buildEditedTarget());
	}

	/** Reconstruct the BackupTarget JSON from the edit-form fields,
	 * carrying forward redacted secret fields by omitting them — the
	 * backend's carry_forward_existing_secrets re-attaches the existing
	 * encrypted blob when the update body has neither plaintext nor
	 * encrypted set. */
	function buildEditedTarget(): BackupProfile['target'] {
		switch (editTargetType) {
			case 'local':
				return { type: 'local', path: editLocalPath };
			case 's3': {
				const t: BackupProfile['target'] = {
					type: 's3',
					endpoint: editS3Endpoint,
					bucket: editS3Bucket,
					access_key: editS3Key,
					region: editS3Region || null,
				} as BackupProfile['target'];
				if (editS3Secret) (t as { secret_key: string }).secret_key = editS3Secret;
				return t;
			}
			case 'sftp':
				return {
					type: 'sftp',
					host: editSftpHost,
					user: editSftpUser,
					path: editSftpPath,
					port: editSftpPort ? parseInt(editSftpPort) : null,
				} as BackupProfile['target'];
			case 'rest': {
				// Same secret-omission shape as S3/B2: only attach
				// `password` when the operator typed a new one in
				// the edit form. Omitting both `password` and
				// `password_encrypted` triggers
				// carry_forward_existing_secrets in the engine,
				// keeping the sealed blob from the previous save.
				const t: BackupProfile['target'] = {
					type: 'rest',
					url: editRestUrl,
					username: editRestUser || null,
				} as BackupProfile['target'];
				if (editRestPassword) (t as { password: string }).password = editRestPassword;
				return t;
			}
			case 'b2': {
				const t: BackupProfile['target'] = {
					type: 'b2',
					bucket: editB2Bucket,
					bucket_id: editB2BucketId,
					account_id: editB2Id,
				} as BackupProfile['target'];
				if (editB2Key) (t as { account_key: string }).account_key = editB2Key;
				return t;
			}
		}
	}

	async function saveEdit() {
		if (!editId) return;
		const profile = profiles.find(p => p.id === editId);
		if (!profile) return;

		const newTarget = buildEditedTarget();
		const targetChanged = JSON.stringify(newTarget) !== editOriginalTargetJson;

		// Pointing the profile at a different destination means the
		// previously-initialized rustic repo is on the old target;
		// the new target is empty. Warn the operator and reset
		// repo_initialized so the WebUI shows "Init Repo" + the
		// scheduler / Run Now path auto-inits on next use.
		if (targetChanged && profile.repo_initialized) {
			const ok = await confirm(
				i18n.t('backups.changeTargetTitle'),
				i18n.t('backups.changeTargetBody'),
			);
			if (!ok) return;
		}

		// Build the update payload without the (potentially redacted
		// "***") password from the existing profile — only re-include
		// password if the operator typed a new value. Same logic the
		// backend carry_forward_existing_secrets relies on: payload
		// omitting both `password` and `password_encrypted` ⇒ keep
		// what's already on disk.
		const { password: _drop, ...profileWithoutPassword } = profile;
		const updated: BackupProfile = {
			...profileWithoutPassword,
			name: editName,
			sources: editSources.split(',').map(s => s.trim()).filter(Boolean),
			schedule: editSchedule.trim() || null,
			retention: {
				keep_last: parseInt(editKeepLast) || null,
				keep_daily: parseInt(editKeepDaily) || null,
				keep_weekly: parseInt(editKeepWeekly) || null,
				keep_monthly: parseInt(editKeepMonthly) || null,
				keep_yearly: parseInt(editKeepYearly) || null,
			},
			target: newTarget,
		};
		if (editPassword) {
			updated.password = editPassword;
		}
		// Trusted CA is not a secret, so we always re-send the current
		// textarea value: empty ⇒ undefined ⇒ engine drops the cert
		// file on disk; non-empty ⇒ engine re-validates + re-writes it.
		updated.trusted_cacert = editTrustedCacert.trim() || undefined;
		// Write protection: only touch it when the operator typed a number. An
		// empty field leaves the spread-in existing value alone, which is what the
		// engine wants — omitting the field keeps an active lock, and it refuses
		// any value that would *shorten* one.
		if (editImmutableDays.trim()) {
			const days = Math.max(1, Math.round(Number(editImmutableDays) || 0));
			updated.immutable_until = Math.floor(Date.now() / 1000) + days * 86_400;
		}

		// When the target changed, force a fresh init on the new
		// destination. Operator clicks Init Repo (or first scheduled
		// run auto-inits) to set up the rustic repo there.
		if (targetChanged) {
			updated.repo_initialized = false;
		}

		const result = await withToast(
			() => client.call<BackupProfile>('backup.profile.update', updated),
			i18n.t('backups.profileUpdated')
		);
		if (result === undefined) return;
		editId = null;
		await refresh();
	}

	// Snapshots viewer
	let viewSnapshotsId: string | null = $state(null);
	let snapshots: BackupSnapshot[] = $state([]);
	let snapshotsLoading = $state(false);

	// Restore dialog
	let restoreSnapshot: BackupSnapshot | null = $state(null);
	let restoreProfileId: string | null = $state(null);
	let restoreFs = $state('');
	let restoreSubpath = $state('');
	let restoreAllowOverwrite = $state(false);

	function openRestore(profileId: string, snap: BackupSnapshot) {
		restoreProfileId = profileId;
		restoreSnapshot = snap;
		restoreFs = filesystems.find(f => f.mounted)?.name ?? '';
		restoreSubpath = '';
		restoreAllowOverwrite = false;
	}

	function closeRestore() {
		restoreSnapshot = null;
		restoreProfileId = null;
	}

	// ── Browse a snapshot and restore selected files ──
	//
	// The dialog is keyed on a profile + snapshot id (not on the snapshots-modal
	// state), so a run on the profile row and a row in the snapshots modal open the
	// same view. Every placement rule the dialog shows is mirrored from the engine
	// (`$lib/backup-restore.ts`); the engine remains the authority.
	let browseProfileId: string | null = $state(null);
	let browseSnapshotId: string | null = $state(null);
	let browseListing = $state<BackupListing | null>(null);
	let browseLoading = $state(false);
	let browseError: string | null = $state(null);
	let browseSelected: string[] = $state([]);
	let browseDestination = $state('');
	let browseOverwrite = $state(false);
	let browsePickerOpen = $state(false);
	let restoreJob = $state<BackupJob | null>(null);
	let restoreReport = $state<BackupRestoreReport | null>(null);
	let restoreError: string | null = $state(null);
	/**
	 * The request a restore was started with, retained so a failed one can be
	 * retried with exactly the same profile/snapshot/paths/destination. The
	 * engine has no "retry job" RPC; a retry is a new `backup.restore`.
	 */
	let restoreRequest = $state<RestoreRequest | null>(null);
	/**
	 * The floating restore window. Hiding or minimising it is a DISPLAY choice:
	 * it clears no timer in the engine, sends no RPC and cannot cancel the job.
	 * That is why the panel exposes "minimise"/"hide" and never a "cancel".
	 */
	let restorePanelMinimised = $state(false);
	let restorePanelHidden = $state(false);
	/** Monotonic request id so a slow browse hop never overwrites a newer one. */
	let browseRequest = 0;

	const browseRowsView = $derived(
		browseListing ? browseRows(browseListing.entries, browseListing.path) : []
	);
	const browseTrailView = $derived(browseListing ? browseTrail(browseListing) : []);
	const browseLabelView = $derived(browseListing ? browseLabel(browseListing) : '');
	const browseTargetsView = $derived(restoreTargets(browseDestination, browseSelected));
	const browseDestinationProblemKey = $derived(
		destinationProblem(browseDestination, filesystems)
	);
	const browseDestinationProblemView = $derived(
		browseDestinationProblemKey ? i18n.t(browseDestinationProblemKey) : null
	);
	const browseCollision = $derived(selectionCollides(browseSelected));
	const restoreBusy = $derived(restoreJob !== null && isRestoreActive(restoreJob));
	const browseCanRestore = $derived(
		canOperateBackups &&
			browseSelected.length > 0 &&
			browseDestinationProblemKey === null &&
			!browseCollision &&
			!restoreBusy
	);

	function openBrowse(profileId: string, snapshotId: string) {
		browseProfileId = profileId;
		browseSnapshotId = snapshotId;
		browseListing = null;
		browseError = null;
		browseSelected = [];
		browseDestination = '';
		browseOverwrite = false;
		// Deliberately do NOT reset `restoreJob`/`restoreReport` here: a restore
		// that is still running belongs to the floating window and the engine,
		// not to this dialog. Opening (or closing) the browse dialog must never
		// make an in-flight restore look cancelled.
		void browsePath('');
	}

	function closeBrowse() {
		browseRequest++;
		browseProfileId = null;
		browseSnapshotId = null;
		browseListing = null;
		browseError = null;
		browseSelected = [];
	}

	/** One level of the snapshot tree; `path` is relative to its root. */
	async function browsePath(path: string) {
		if (!browseProfileId || !browseSnapshotId) return;
		const request = ++browseRequest;
		browseLoading = true;
		try {
			const result = await client.call<BackupListing>('backup.browse', {
				profile_id: browseProfileId,
				snapshot: browseSnapshotId,
				path
			});
			if (request !== browseRequest) return;
			browseListing = result;
			browseError = null;
		} catch (error) {
			if (request !== browseRequest) return;
			// Keep the previous listing rather than blanking the dialog on one bad hop.
			browseError = error instanceof Error ? error.message : String(error);
		} finally {
			if (request === browseRequest) browseLoading = false;
		}
	}

	function activateBrowseRow(row: BackupBrowseRow) {
		if (row.is_dir) {
			void browsePath(row.path);
			return;
		}
		browseSelected = toggleSelection(browseSelected, row.path);
	}

	function toggleBrowseSelection(path: string) {
		browseSelected = toggleSelection(browseSelected, path);
	}

	async function startSelectiveRestore() {
		if (!browseProfileId || !browseSnapshotId || !browseCanRestore) return;
		const profileId = browseProfileId;
		const snapshotId = browseSnapshotId;
		const paths = [...browseSelected];
		const destination = browseDestination.trim().replace(/\/+$/, '');
		const overwrite = browseOverwrite;
		restoreReport = null;
		restoreError = null;
		const job = await withToast(
			() => client.call<BackupJob>('backup.restore', {
				profile_id: profileId,
				snapshot: snapshotId,
				paths,
				destination,
				overwrite
			}),
			i18n.t('backups.restoreStarted')
		);
		if (!job) return;
		restoreRequest = selectiveRestoreRequest(profileId, snapshotId, paths, destination, overwrite);
		trackRestoreJob(job);
	}

	/**
	 * Adopt a restore job in the floating window. Resetting the panel here is a
	 * UI choice; it sends nothing to the engine and clears no server-side work.
	 */
	function trackRestoreJob(job: BackupJob) {
		restoreJob = job;
		restorePanelMinimised = false;
		restorePanelHidden = false;
		upsertJob(job);
		scheduleJobPoll(0);
	}

	/** Retry a failed restore with the exact same request (new RPC call). */
	async function retryRestore() {
		if (!restoreRequest) return;
		restoreReport = null;
		restoreError = null;
		const job = await withToast(
			() => client.call<BackupJob>('backup.restore', restoreRequestPayload(restoreRequest as RestoreRequest)),
			i18n.t('backups.restoreStarted')
		);
		if (!job) return;
		trackRestoreJob(job);
	}

	/** Dismiss the floating window's DISPLAY. The engine job is untouched. */
	function dismissRestorePanel() {
		restoreJob = null;
		restoreReport = null;
		restoreError = null;
		restoreRequest = null;
		restorePanelMinimised = false;
		restorePanelHidden = false;
	}

	/** Verification reports produced in this session, keyed by profile. The
	 * persisted verdict lives on `profile.last_run.verification`; the live
	 * report carries the per-file detail rows the dialog renders. */
	let verifyReports: Record<string, BackupVerification> = $state({});
	/** Profile whose verification report dialog is open. */
	let viewVerifyProfile: BackupProfile | null = $state(null);

	/** The verdict to show for a profile: the freshest in-session report,
	 * then the record persisted on its last run. */
	function verificationFor(profile: BackupProfile): BackupVerificationRecord | null {
		return latestVerification(
			verifyReports[profile.id] ?? null,
			profile.last_run?.verification ?? null,
		);
	}

	// ── Engine job polling: ONE timer, gated by C8 ─────────────────────────
	// The engine owns the job. This surface only reads the registry; closing or
	// minimising it clears these timers and nothing else.
	function isDocumentHidden(): boolean {
		return typeof document !== 'undefined' && document.visibilityState === 'hidden';
	}

	function onVisibilityChange() {
		documentHidden = isDocumentHidden();
	}

	function clearJobPoll() {
		if (jobPoll !== null) {
			clearTimeout(jobPoll);
			jobPoll = null;
		}
	}

	function clearStatePoll() {
		if (statePoll !== null) {
			clearTimeout(statePoll);
			statePoll = null;
		}
	}

	function hasActiveWork(): boolean {
		return engineJobs.some(isActiveJob) || (restoreJob !== null && isActiveJob(restoreJob));
	}

	/** Add or replace one job in the local mirror of the engine registry. */
	function upsertJob(job: BackupJob) {
		const index = engineJobs.findIndex((existing) => existing.id === job.id);
		engineJobs =
			index === -1
				? [job, ...engineJobs]
				: engineJobs.map((existing) => (existing.id === job.id ? job : existing));
		notifiedJobIds.delete(job.id);
	}

	/** Replace a job's snapshot without disturbing the failure-notified set. */
	function replaceJob(job: BackupJob) {
		engineJobs = engineJobs.map((existing) => (existing.id === job.id ? job : existing));
	}

	function scheduleJobPoll(delay = JOB_POLL_MS) {
		clearJobPoll();
		if (!hasActiveWork()) {
			jobsPollDeferred = false;
			return;
		}
		if (!shouldPollJobs(active, documentHidden, true)) {
			// The window is in the background (or minimized): stop the display
			// polling and let the resume effect pick it up. The engine keeps working.
			jobsPollDeferred = true;
			return;
		}
		jobsPollDeferred = false;
		jobPoll = setTimeout(() => void pollEngineJobs(), delay);
	}

	function scheduleStatePoll() {
		clearStatePoll();
		if (!backupPollingAllowed(active, documentHidden)) {
			statePollDeferred = true;
			return;
		}
		statePollDeferred = false;
		statePoll = setTimeout(() => {
			void refresh().then(() => scheduleStatePoll());
		}, STATE_POLL_MS);
	}

	/**
	 * One round of job-registry polling.
	 *
	 * `backup.jobs.list` is the engine's whole in-memory registry, not a
	 * per-connection view: a job started before this window mounted shows up
	 * here, and a job started here keeps running after the window is gone.
	 * The per-file verify and restore reports come from their own status RPCs,
	 * exactly the calls the old per-profile pollers made.
	 */
	async function pollEngineJobs() {
		jobPoll = null;
		if (!viewAlive) return;
		if (!backupPollingAllowed(active, documentHidden)) {
			jobsPollDeferred = true;
			return;
		}
		const before = new Map(engineJobs.map((job) => [job.id, job]));
		let nextJobs = engineJobs;
		try {
			nextJobs = await client.call<BackupJob[]>('backup.jobs.list');
		} catch {
			// Transient disconnect: keep the last known registry on screen.
		}
		if (!viewAlive) return;
		engineJobs = nextJobs;

		// Per-file verification reports (the registry entry alone is not enough
		// to render the drill's detail dialog).
		for (const job of nextJobs) {
			if (job.kind !== 'verify') continue;
			const prior = before.get(job.id);
			if (!isActiveJob(job) && prior === undefined) continue;
			if (notifiedJobIds.has(job.id)) continue;
			try {
				const status = await client.call<BackupVerifyStatus>('backup.verify.status', {
					job_id: job.id
				});
				if (!viewAlive) return;
				if (status.report) verifyReports[job.profile_id] = status.report;
				replaceJob(status.job);
			} catch {
				// The entry was GC'd or the engine disconnected; the other jobs
				// still poll on the next round.
			}
		}

		// The tracked restore's per-item report comes from its status RPC.
		if (restoreJob) {
			try {
				const status = await client.call<BackupRestoreStatus>('backup.restore.status', {
					job_id: restoreJob.id
				});
				if (!viewAlive) return;
				if (restoreJob.id === status.job.id) {
					restoreJob = status.job;
					if (status.report) restoreReport = status.report;
					if (status.job.state === 'failed') {
						restoreError = status.job.error ?? i18n.t('backups.restoreFailed');
					}
				}
			} catch {
				// The job entry was GC'd; stop calling a dead endpoint and let the
				// next `backup.jobs.list` round decide whether work is still active.
			}
		}

		// Toast + refresh once per job that crossed into a terminal state while
		// this surface was looking at it. A job that was already finished when the
		// view mounted is history, not news.
		const finishedNow = nextJobs.filter((job) => {
			const prior = before.get(job.id);
			return (
				!isActiveJob(job) &&
				prior !== undefined &&
				isActiveJob(prior) &&
				!notifiedJobIds.has(job.id)
			);
		});
		for (const job of finishedNow) {
			notifiedJobIds.add(job.id);
			if (job.state === 'failed') {
				await withToast(
					() => Promise.reject({ message: job.error ?? i18n.t('backups.jobFailed') }),
					''
				);
			}
		}
		if (finishedNow.length > 0) await refresh();
		scheduleJobPoll();
	}

	// C8's other half: react to `active` / visibility CHANGING, not only to the
	// next scheduled tick. Becoming backgrounded clears a queued poll at once;
	// becoming active again fetches immediately instead of showing a stale
	// percentage for a whole interval.
	$effect(() => {
		const allowed = backupPollingAllowed(active, documentHidden);
		if (!allowed) {
			clearJobPoll();
			clearStatePoll();
			if (hasActiveWork()) jobsPollDeferred = true;
			statePollDeferred = true;
			if (runLogPoll !== null) {
				clearTimeout(runLogPoll);
				runLogPoll = null;
				runLogPollDeferred = true;
			}
			return;
		}
		const resumeJobs = jobsPollDeferred;
		const resumeState = statePollDeferred;
		const resumeRunLog = runLogPollDeferred;
		if (resumeJobs) {
			jobsPollDeferred = false;
			void pollEngineJobs();
		}
		if (resumeState) {
			statePollDeferred = false;
			scheduleStatePoll();
		}
		if (resumeRunLog) {
			runLogPollDeferred = false;
			if (viewRunLogProfile) void loadRunLogs();
		}
	});


	/** Common path for backup.repo.init / backup.run / backup.repo.check.
	 * Fire the RPC and hand the returned handle to the registry poller; the
	 * terminal transition is detected there exactly once. */
	async function startBackupJob(
		profileId: string,
		method: 'backup.repo.init' | 'backup.run' | 'backup.repo.check',
		startMessage: string,
	) {
		const job = await withToast(
			() => client.call<BackupJob>(method, { id: profileId }),
			startMessage,
		);
		if (!job) return;
		upsertJob(job);
		scheduleJobPoll(0);
	}

	/** Whole-snapshot restore through the existing dialog, tracked by the same
	 * registry poller (and by the floating progress window). */
	async function startRestore() {
		if (!restoreProfileId || !restoreSnapshot || !restoreFs) return;
		const sub = restoreSubpath.replace(/^\/+/, '').trim();
		const dest = sub ? `/fs/${restoreFs}/${sub}` : `/fs/${restoreFs}`;
		const profileId = restoreProfileId;
		const snapshotId = restoreSnapshot.id;
		const allow = restoreAllowOverwrite;
		closeRestore();
		const job = await withToast(
			() => client.call<BackupJob>('backup.restore', {
				id: profileId,
				snapshot_id: snapshotId,
				dest,
				allow_overwrite: allow,
			}),
			i18n.t('backups.restoreStarted'),
		);
		if (!job) return;
		restoreRequest = wholeRestoreRequest(profileId, snapshotId, dest, allow);
		trackRestoreJob(job);
	}

	onMount(async () => {
		document.addEventListener('visibilitychange', onVisibilityChange);
		documentHidden = isDocumentHidden();
		await Promise.all([refresh(), loadRecoveryContext()]);
		if (!viewAlive) return;
		loading = false;
		// Load filesystems (and subvolumes) up front rather than only when
		// the create form is opened — the restore dialog's destination
		// filesystem <select> needs this list too, and it may be reached
		// straight from Snapshots without ever opening Create.
		loadSourceData();
		// Fetch the at-rest secrets backend status (cheap RPC, runs a
		// systemd-creds probe round-trip server-side) and drop the
		// result into the page-header pill. Errors degrade silently
		// to "no pill" — better no badge than a misleading one.
		try {
			secretsStatus = await client.call<SecretsStatus>('backup.secrets_status');
		} catch { /* leave null */ }
		if (!viewAlive) return;

		// Rehydrate from the engine registry. A job started before this mount —
		// including one started by a window that has since been closed — is in
		// `backup.jobs.list`, so the board never depends on this session's
		// memory of starting it.
		try {
			engineJobs = await client.call<BackupJob[]>('backup.jobs.list');
		} catch { /* older engine without jobs.list: board stays empty */ }
		if (!viewAlive) return;
		// A restore that was still moving when this surface was closed/minimized
		// comes back as a floating window: the engine kept running it, and the
		// first poll fills in its progress and report. (The original request is
		// not recoverable from the engine, so Retry is not offered for a panel
		// rehydrated this way — only for one started in this mount.)
		const adoptedRestore = activeRestoreJob(engineJobs);
		if (adoptedRestore) {
			restoreJob = adoptedRestore;
			restorePanelHidden = false;
			restorePanelMinimised = false;
		}
		scheduleStatePoll();
		scheduleJobPoll(0);

		// Auto-open create form with config preset from `?create=config`. The
		// ROUTE adapter reads the query; window mode ignores it (createFromRoute
		// is false whenever a host is mounted).
		if (createFromRoute && isAdmin) {
			showCreate = true;
			newName = 'ATNAS System Recovery';
			newSources = recoverySources.map(source => source.path).join(', ');
			newSchedule = '0 3 * * *';
			selectedSources = new Set(recoverySources.map(source => source.path));
		}
	});

	onDestroy(() => {
		viewAlive = false;
		backupStateRequest++;
		runLogRequest++;
		document.removeEventListener('visibilitychange', onVisibilityChange);
		clearJobPoll();
		clearStatePoll();
		if (runLogPoll) clearTimeout(runLogPoll);
		// There is deliberately no RPC here. Closing/minimising a window is not a
		// cancellation: the engine owns the job (tokio task + JobRegistry) and no
		// backup cancel RPC exists, so this cleanup can only stop THIS view's
		// timers. A reopen re-reads the job with `backup.jobs.list`.
	});

	async function refresh() {
		const request = ++backupStateRequest;
		try {
			const [nextProfiles, nextStatus, schedules] = await Promise.all([
				client.call<BackupProfile[]>('backup.profile.list'),
				client.call<BackupStatus>('backup.status'),
				client.call<BackupScheduleEntry[]>('backup.schedule.list'),
			]);
			if (!viewAlive || request !== backupStateRequest) return;
			profiles = nextProfiles;
			backupStatus = nextStatus;
			scheduleEntries = Object.fromEntries(schedules.map(entry => [entry.profile_id, entry]));
			window.dispatchEvent(new Event(RECOVERY_BACKUP_CHANGED_EVENT));
			// One list per initialised repository: the restore-point timeline and
			// the per-row snapshot count share it, so there is no second fetch.
			const withRepos = profiles.filter(profile => profile.repo_initialized);
			const lists = await Promise.all(withRepos.map(async (profile) => {
				try {
					return await client.call<BackupSnapshot[]>('backup.snapshots', { id: profile.id });
				} catch {
					return [] as BackupSnapshot[];
				}
			}));
			if (!viewAlive || request !== backupStateRequest) return;
			snapshotsByProfile = Object.fromEntries(
				withRepos.map((profile, index) => [profile.id, lists[index]])
			);
		} catch { /* ignore */ }
	}

	async function createProfile() {
		if (!newName || !newSources || !newPassword) { createTried = true; return; }
		createTried = false;
		const target = newTargetType === 'local' ? { type: 'local' as const, path: newLocalPath }
			: newTargetType === 's3' ? { type: 's3' as const, endpoint: newS3Endpoint, region: newS3Region || undefined, bucket: newS3Bucket, access_key: newS3Key, secret_key: newS3Secret }
			: newTargetType === 'sftp' ? { type: 'sftp' as const, host: newSftpHost, user: newSftpUser, path: newSftpPath, port: parseInt(newSftpPort) || undefined }
			: newTargetType === 'rest' ? { type: 'rest' as const, url: newRestUrl, username: newRestUser || null, password: newRestPassword || null }
			: { type: 'b2' as const, bucket: newB2Bucket, bucket_id: newB2BucketId, account_id: newB2Id, account_key: newB2Key };

		const profile = {
			id: '',
			name: newName,
			enabled: true,
			sources: newSources.split(',').map(s => s.trim()).filter(Boolean),
			target,
			schedule: newSchedule.trim() || null,
			retention: {
				keep_last: parseInt(newKeepLast) || null,
				keep_daily: parseInt(newKeepDaily) || null,
				keep_weekly: parseInt(newKeepWeekly) || null,
				keep_monthly: parseInt(newKeepMonthly) || null,
				keep_yearly: parseInt(newKeepYearly) || null,
			},
			password: newPassword,
			snapshot_before: true,
			repo_initialized: false,
			last_run: null,
			trusted_cacert: newTrustedCacert.trim() || undefined,
		};

		const created = await withToast(
			() => client.call('backup.profile.create', profile),
			i18n.t('backups.profileCreated')
		);
		if (created === undefined) return;
		showCreate = false;
		resetCreateForm();
		await refresh();
	}

	async function deleteProfile(id: string) {
		if (!await confirm(i18n.t('backups.deleteTitle'), i18n.t('backups.deleteBody'))) return;
		await withToast(() => client.call('backup.profile.delete', { id }), i18n.t('backups.profileDeleted'));
		await refresh();
	}

	async function initRepo(id: string) {
		await startBackupJob(id, 'backup.repo.init', i18n.t('backups.initStarted'));
	}

	async function runBackup(id: string) {
		await startBackupJob(id, 'backup.run', i18n.t('backups.backupStarted'));
	}

	async function checkRepo(id: string) {
		await startBackupJob(id, 'backup.repo.check', i18n.t('backups.checkStarted'));
	}

	/** Start a restore drill and poll `backup.verify.status` (not the generic
	 * job getter) so the per-file report lands in `verifyReports` even though
	 * a mismatch ends the job as failed. A failed drill shows the engine's
	 * message as a toast and the destructive badge stays on the row. */
	async function verifyProfile(profileId: string) {
		const job = await withToast(
			() => client.call<BackupJob>('backup.verify', { profile_id: profileId }),
			i18n.t('backups.verifyStarted'),
		);
		if (!job) return;
		upsertJob(job);
		scheduleJobPoll(0);
	}

	async function loadSnapshots(id: string) {
		viewSnapshotsId = id;
		snapshotsLoading = true;
		try {
			snapshots = await client.call<BackupSnapshot[]>('backup.snapshots', { id });
			snapshotsByProfile = { ...snapshotsByProfile, [id]: snapshots };
		} catch { snapshots = []; }
		snapshotsLoading = false;
	}

	/** Day-name keys, indexed like `getDay()`; an unknown weekday falls back
	 * to the raw cron field, which is what the operator typed. */
	const WEEKDAY_KEYS = [
		'backups.weekday.sunday',
		'backups.weekday.monday',
		'backups.weekday.tuesday',
		'backups.weekday.wednesday',
		'backups.weekday.thursday',
		'backups.weekday.friday',
		'backups.weekday.saturday',
	];

	function describeSchedule(cron: string): string {
		const parts = cron.trim().split(/\s+/);
		if (parts.length !== 5) return i18n.t('backups.cronRaw', { cron });
		const [min, hour, dom, mon, dow] = parts;
		const scalar = (value: string) => /^\d+$/.test(value);
		const time = `${hour.padStart(2, '0')}:${min.padStart(2, '0')}`;
		if (dom === '*' && mon === '*' && dow === '*' && scalar(min)) {
			if (hour === '*') return i18n.t('backups.everyHour', { minute: min.padStart(2, '0') });
			if (!scalar(hour)) return i18n.t('backups.cronRaw', { cron });
			return i18n.t('backups.dailyAt', { time });
		}
		if (dom === '*' && mon === '*' && scalar(dow) && scalar(hour) && scalar(min)) {
			const d = parseInt(dow);
			const day = WEEKDAY_KEYS[d === 7 ? 0 : d] ?? dow;
			return i18n.t('backups.weeklyAt', { day: i18n.t(day), time });
		}
		if (scalar(dom) && mon === '*' && dow === '*' && scalar(hour) && scalar(min)) {
			return i18n.t('backups.monthlyAt', { day: dom, time });
		}
		return i18n.t('backups.cronRaw', { cron });
	}

	function formatScheduleTimestamp(timestamp: string): string {
		const date = new Date(timestamp);
		if (Number.isNaN(date.getTime())) return timestamp;
		// The engine records schedule times in UTC; the zone marker is part of
		// what the row shows, so it stays (and is named by the locale).
		return formatDateTime(date, {
			dateStyle: 'medium',
			timeStyle: 'short',
			timeZone: 'UTC',
			timeZoneName: 'short',
		});
	}

	function targetSummary(t: BackupProfile['target']): string {
		if (t.type === 'local') return t.path;
		if (t.type === 's3') return `s3://${t.bucket}`;
		if (t.type === 'sftp') return `${t.user}@${t.host}:${t.path}`;
		if (t.type === 'rest') return t.url;
		if (t.type === 'b2') return `b2:${t.bucket}`;
		return '?';
	}

	function formatRunTimestamp(timestamp: string): string {
		const date = new Date(timestamp);
		if (Number.isNaN(date.getTime())) return timestamp;
		return formatDateTime(date, {
			dateStyle: 'medium',
			timeStyle: 'medium',
			timeZoneName: 'short',
		});
	}

	/** Unix seconds from the timeline model → the same locale-aware stamp. */
	function formatUnixTimestamp(seconds: number): string {
		return formatRunTimestamp(new Date(seconds * 1000).toISOString());
	}

	function profileFor(profileId: string): BackupProfile | null {
		return profiles.find(profile => profile.id === profileId) ?? null;
	}

	/** The engine's job only carries the id; prefer the human name, fall back to it. */
	function profileName(profileId: string): string {
		return profileFor(profileId)?.name ?? profileId;
	}

	/** Retry = a NEW request of the same kind. Never mutates a job entry. */
	function retryFailure(profileId: string, retry: RetryKind): void {
		switch (retry) {
			case 'run':
				void runBackup(profileId);
				return;
			case 'init':
				void initRepo(profileId);
				return;
			case 'check':
				void checkRepo(profileId);
				return;
			case 'verify':
				void verifyProfile(profileId);
				return;
		}
	}

	/** A job's next scheduled run, straight from `backup.schedule.list`. */
	function nextRunFor(profileId: string): string | null {
		return scheduleEntries[profileId]?.next_run_at ?? null;
	}

	function closeRunLogs() {
		runLogRequest++;
		viewRunLogProfile = null;
		runLogOutput = '';
		runLogLoading = false;
		if (runLogPoll) {
			clearTimeout(runLogPoll);
			runLogPoll = null;
		}
	}

	/** The last-run block shared by the read-only and the journal paths. */
	function recordedResult(profile: BackupProfile): string {
		return profile.last_run
			? i18n.t('backups.latestRecorded', {
				time: formatRunTimestamp(profile.last_run.timestamp),
				message: profile.last_run.message,
			})
			: i18n.t('backups.noRecordedRun');
	}

	async function loadRunLogs() {
		if (!viewRunLogProfile || runLogLoading) return;
		if (runLogPoll) {
			clearTimeout(runLogPoll);
			runLogPoll = null;
		}
		const current = profiles.find(profile => profile.id === viewRunLogProfile?.id) ?? viewRunLogProfile;
		if (!isAdmin) {
			viewRunLogProfile = current;
			runLogOutput = recordedResult(current);
			return;
		}
		const wasRunning = activeJobs[current.id]?.kind === 'run_backup'
			&& (activeJobs[current.id].state === 'pending' || activeJobs[current.id].state === 'running');
		const request = ++runLogRequest;
		viewRunLogProfile = current;
		runLogLoading = true;
		try {
			const grep = current.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
			const journal = await client.call<string>('system.logs', {
				unit: 'atnas-engine',
				lines: 500,
				grep: `(${grep}.*kind run|Starting backup.*${grep}|Backup completed.*${grep}|Backup failed.*${grep}|Auto-prune failed.*${grep})`,
			});
			if (request !== runLogRequest || viewRunLogProfile?.id !== current.id) return;
			const latest = profiles.find(profile => profile.id === current.id) ?? current;
			viewRunLogProfile = latest;
			const recorded = recordedResult(latest);
			runLogOutput = journal.trim()
				? `${journal.trimEnd()}\n\n${recorded}`
				: i18n.t('backups.noMatchingJournal', { recorded });
		} catch {
			if (request !== runLogRequest || viewRunLogProfile?.id !== current.id) return;
			const latest = profiles.find(profile => profile.id === current.id) ?? current;
			viewRunLogProfile = latest;
			runLogOutput = i18n.t('backups.journalUnavailable', { recorded: recordedResult(latest) });
		} finally {
			if (request === runLogRequest) {
				runLogLoading = false;
				const currentJob = activeJobs[current.id];
				const stillRunning = currentJob?.kind === 'run_backup'
					&& (currentJob.state === 'pending' || currentJob.state === 'running');
				if (viewRunLogProfile?.id === current.id && (wasRunning || stillRunning)) {
					// C8: the run-log refresh is display polling, so it obeys the same
					// gate as the job board. No timer runs while the page is hidden or
					// the window is not active; the resume effect picks it up.
					if (backupPollingAllowed(active, documentHidden)) {
						runLogPoll = setTimeout(loadRunLogs, 3_000);
					} else {
						runLogPollDeferred = true;
					}
				}
			}
		}
	}

	function openRunLogs(profile: BackupProfile) {
		if (runLogPoll) clearTimeout(runLogPoll);
		viewRunLogProfile = profile;
		runLogOutput = '';
		void loadRunLogs();
	}

	function profileHasSystemSources(profile: BackupProfile): boolean {
		return profile.sources.some(source => {
			const components = source.split('/').filter(component => component && component !== '.');
			return !source.startsWith('/')
				|| components.length < 2
				|| components[0] !== 'fs'
				|| components.slice(1).some(component => component === '.' || component === '..');
		});
	}

	/** Recovery-source labels live in $lib/recoveryBackup as English defaults;
	 * map the known paths to catalog keys so the checkbox list translates while
	 * the shared module stays locale-agnostic. An unknown path keeps its label. */
	const RECOVERY_SOURCE_KEYS: Record<string, string> = {
		'/var/lib/atnas': 'backups.recoverySource.atnasSettings',
		'/etc/nixos': 'backups.recoverySource.nixosConfig',
		'/var/lib/caddy': 'backups.recoverySource.caddy',
		'/var/lib/systemd/credential.secret': 'backups.recoverySource.credentialSecret',
		'/etc/machine-id': 'backups.recoverySource.machineId',
		'/var/lib/sbctl': 'backups.recoverySource.sbctl',
	};

	function recoverySourceLabel(source: { path: string; label: string }): string {
		const key = RECOVERY_SOURCE_KEYS[source.path];
		return key ? i18n.t(key) : source.label;
	}

	function hasRecoverySource(rawSources: string): boolean {
		const sources = new Set(rawSources.split(',').map(source => source.trim()).filter(Boolean));
		return recoverySources.some(source => sources.has(source.path));
	}
</script>

<div class="space-y-4">
	<div class="page-head">
		<div class="min-w-0">
			<h1 class="page-title">{i18n.t('nav.backups')}</h1>
			<p class="page-sub">{i18n.t('backups.subtitle')}</p>
		</div>
	</div>

	<div class="mb-4 flex items-center gap-3">
		{#if canOperateBackups}
		<Button size="sm" onclick={() => { showCreate = !showCreate; if (showCreate) loadSourceData(); }}>
			{showCreate ? i18n.t('common.cancel') : i18n.t('backups.createBackup')}
		</Button>
		{/if}
		{#if secretsStatus}
			{#if secretsStatus.status === 'available' && secretsStatus.backend === 'tpm-and-host'}
				<Badge variant="default" class="text-[0.65rem]"
					title={i18n.t('backups.secretsTpmTitle')}>
					{i18n.t('backups.secretsTpm')}
				</Badge>
			{:else if secretsStatus.status === 'available' && secretsStatus.backend === 'host-only'}
				<Badge variant="secondary" class="text-[0.65rem]"
					title={i18n.t('backups.secretsEncryptedTitle')}>
					{i18n.t('backups.secretsEncrypted')}
				</Badge>
			{:else if secretsStatus.status === 'unavailable'}
				<Badge variant="destructive" class="text-[0.65rem]"
					title={i18n.t('backups.secretsPlaintextTitle', { reason: secretsStatus.reason })}>
					{i18n.t('backups.secretsPlaintext')}
				</Badge>
			{/if}
		{/if}
		{#if restoreJob && restorePanelHidden}
			<Button size="sm" variant="secondary" onclick={() => (restorePanelHidden = false)}>
				<Activity size={14} class="mr-1" aria-hidden="true" />
				{i18n.t('backups.restorePanelShow')}
			</Button>
		{/if}
	</div>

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
		{#if jobCardsView.length === 0}
			<p class="text-sm text-muted-foreground">{i18n.t('backups.jobsEmpty')}</p>
		{:else}
			<ul class="grid gap-3 md:grid-cols-2">
				{#each jobCardsView as job (job.id)}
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
											<Button size="xs" variant="outline" onclick={() => retryFailure(job.profile_id, retry)}>{i18n.t('backups.retry')}</Button>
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

	{#if backupStatus?.running}
		<div class="flex items-center gap-2 rounded-md border border-blue-500/30 bg-blue-500/10 px-4 py-2 text-sm text-info-foreground">
			<div class="h-3 w-3 animate-spin rounded-full border-2 border-blue-400 border-t-transparent"></div>
			{i18n.t('backups.inProgress')}
		</div>
	{/if}

	{#if showCreate}
		<Card>
			<CardContent class="pt-6 space-y-4">
				<h3 class="text-lg font-semibold">{i18n.t('backups.newProfile')}</h3>

				<div>
					<Label for="bk-name">{i18n.t('backups.name')} {#if !newName && createTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('backups.required')}</span>{/if}</Label>
					<Input id="bk-name" bind:value={newName} placeholder={i18n.t('backups.namePlaceholder')} class="mt-1 max-w-sm {requiredFieldCls(!newName, createTried)}" />
				</div>

				<div>
					<Label>{i18n.t('backups.sources')} {#if !newSources && createTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('backups.required')}</span>{/if}</Label>
					<div class="mt-1 space-y-1">
						{#if isAdmin}
							<!-- Recovery-sensitive host state is Admin-only. The backend
							     enforces the same boundary for direct RPC callers. -->
							{#each recoverySources as source}
								<label class="flex items-center gap-2 text-sm cursor-pointer rounded px-2 py-1 hover:bg-muted/30 {selectedSources.has(source.path) ? 'bg-muted/20' : ''}">
									<input type="checkbox" checked={selectedSources.has(source.path)} onchange={() => toggleSource(source.path)} class="rounded border-input" />
									<span class="font-mono text-xs">{source.path}</span>
									<span class="text-xs text-muted-foreground">{recoverySourceLabel(source)}</span>
								</label>
							{/each}
						{/if}
						<!-- Whole-filesystem sources. Useful when the user wants
						     everything under a pool without picking subvolumes
						     individually. -->
						{#each filesystems.filter(f => f.mounted) as fs}
							{@const path = `/fs/${fs.name}`}
							<label class="flex items-center gap-2 text-sm cursor-pointer rounded px-2 py-1 hover:bg-muted/30 {selectedSources.has(path) ? 'bg-muted/20' : ''}">
								<input type="checkbox" checked={selectedSources.has(path)} onchange={() => toggleSource(path)} class="rounded border-input" />
								<span class="font-mono text-xs">{path}</span>
								<span class="text-xs text-muted-foreground">{i18n.t('backups.wholeFilesystem')}</span>
							</label>
						{/each}
						<!-- Subvolumes -->
						{#each subvolumes as sv}
							{@const path = `/fs/${sv.filesystem}/${sv.name}`}
							<label class="flex items-center gap-2 text-sm cursor-pointer rounded px-2 py-1 hover:bg-muted/30 {selectedSources.has(path) ? 'bg-muted/20' : ''}">
								<input type="checkbox" checked={selectedSources.has(path)} onchange={() => toggleSource(path)} class="rounded border-input" />
								<span class="font-mono text-xs">{path}</span>
							</label>
						{/each}
					</div>
					<div class="mt-2 flex gap-2">
						<Input bind:value={newSources} placeholder={i18n.t(isAdmin ? 'backups.additionalPathsAdmin' : 'backups.additionalPaths')} class="font-mono text-xs" />
						<Button variant="outline" size="sm" onclick={() => { createPickerOpen = true; }} title={i18n.t('backups.browseTitle')}>
							<FolderOpen size={14} class="mr-1" /> {i18n.t('backups.browse')}
						</Button>
					</div>
					{#if hasRecoverySource(newSources)}
						<div class="mt-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-warning-foreground">
							{i18n.t('backups.recoveryWarning')}
						</div>
					{/if}
				</div>

				<div>
					<Label>{i18n.t('backups.target')}</Label>
					<div class="mt-1 flex w-fit rounded-md border border-border text-xs">
						{#each ['local', 's3', 'sftp', 'rest', 'b2'] as t}
							<button onclick={() => newTargetType = t as typeof newTargetType}
								class="px-3 py-1.5 font-medium transition-colors first:rounded-l-md last:rounded-r-md {newTargetType === t ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}"
							>{t.toUpperCase()}</button>
						{/each}
					</div>
				</div>

				{#if newTargetType === 'local'}
					<div>
						<Label for="bk-local-path">{i18n.t('backups.path')}</Label>
						<div class="mt-1 flex gap-2">
							<Input id="bk-local-path" bind:value={newLocalPath} placeholder="/fs/first/backups" class="font-mono" />
							{#if newLocalPath && newLocalPath.match(/^\/fs\/\w+\//)}
								{@const parts = newLocalPath.match(/^\/fs\/(\w+)\/(.+)/)}
								{#if parts}
									<Button size="sm" variant="secondary" onclick={async () => {
										await withToast(
											() => client.call('subvolume.create', { filesystem: parts[1], name: parts[2] }),
											i18n.t('backups.subvolumeCreated', { name: parts[2], fs: parts[1] })
										);
									}}>{i18n.t('backups.createSubvolume')}</Button>
								{/if}
							{/if}
						</div>
						{#if filesystems.length > 0 && !newLocalPath}
							<div class="mt-2 flex flex-wrap gap-2">
								{#each filesystems.filter(f => f.mounted) as fs}
									<Button size="xs" variant="secondary" onclick={() => newLocalPath = `/fs/${fs.name}/backups`}>
										/fs/{fs.name}/backups
									</Button>
								{/each}
							</div>
						{/if}
					</div>
				{:else if newTargetType === 's3'}
					<div class="grid grid-cols-2 gap-3">
						<div><Label for="bk-s3-ep">{i18n.t('backups.endpoint')}</Label><Input id="bk-s3-ep" bind:value={newS3Endpoint} placeholder={i18n.t('backups.placeholderS3Endpoint')} class="mt-1 font-mono" /></div>
						<div><Label for="bk-s3-rg">{i18n.t('backups.region')}</Label><Input id="bk-s3-rg" bind:value={newS3Region} placeholder={i18n.t('backups.placeholderS3Region')} class="mt-1 font-mono" /></div>
						<div><Label for="bk-s3-bk">{i18n.t('backups.bucket')}</Label><Input id="bk-s3-bk" bind:value={newS3Bucket} placeholder={i18n.t('backups.placeholderS3Bucket')} class="mt-1 font-mono" /></div>
						<div><Label for="bk-s3-key">{i18n.t('backups.accessKey')}</Label><Input id="bk-s3-key" bind:value={newS3Key} class="mt-1 font-mono" /></div>
						<div><Label for="bk-s3-sec">{i18n.t('backups.secretKey')}</Label><Input id="bk-s3-sec" type="password" bind:value={newS3Secret} class="mt-1 font-mono" /></div>
					</div>
				{:else if newTargetType === 'sftp'}
					<div class="grid grid-cols-4 gap-3">
						<div><Label for="bk-sftp-h">{i18n.t('backups.host')}</Label><Input id="bk-sftp-h" bind:value={newSftpHost} placeholder={i18n.t('backups.placeholderSftpHost')} class="mt-1 font-mono" /></div>
						<div><Label for="bk-sftp-port">{i18n.t('backups.port')}</Label><Input id="bk-sftp-port" type="number" bind:value={newSftpPort} placeholder="22" class="mt-1 font-mono" /></div>
						<div><Label for="bk-sftp-u">{i18n.t('backups.user')}</Label><Input id="bk-sftp-u" bind:value={newSftpUser} placeholder={i18n.t('backups.placeholderSftpUser')} class="mt-1 font-mono" /></div>
						<div><Label for="bk-sftp-p">{i18n.t('backups.path')}</Label><Input id="bk-sftp-p" bind:value={newSftpPath} placeholder="/backups/atnas" class="mt-1 font-mono" /></div>
					</div>
				{:else if newTargetType === 'rest'}
					<div>
						<Label for="bk-rest">{i18n.t('backups.restUrl')}</Label>
						<Input id="bk-rest" bind:value={newRestUrl} placeholder="https://rest-server:8000/atnas" class="mt-1 font-mono" />
						<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.restUrlHelp')}</p>
					</div>
					<div class="grid grid-cols-2 gap-3">
						<div><Label for="bk-rest-user">{i18n.t('backups.username')}</Label><Input id="bk-rest-user" bind:value={newRestUser} placeholder={i18n.t('backups.placeholderRestUser')} class="mt-1 font-mono" /></div>
						<div><Label for="bk-rest-pass">{i18n.t('backups.password')}</Label><Input id="bk-rest-pass" type="password" bind:value={newRestPassword} class="mt-1 font-mono" /></div>
					</div>
				{:else if newTargetType === 'b2'}
					<div class="grid grid-cols-2 gap-3">
						<div><Label for="bk-b2-bk">{i18n.t('backups.bucketName')}</Label><Input id="bk-b2-bk" bind:value={newB2Bucket} class="mt-1 font-mono" /></div>
						<div><Label for="bk-b2-bkid">{i18n.t('backups.bucketId')}</Label><Input id="bk-b2-bkid" bind:value={newB2BucketId} class="mt-1 font-mono" /></div>
						<div><Label for="bk-b2-id">{i18n.t('backups.applicationKeyId')}</Label><Input id="bk-b2-id" bind:value={newB2Id} class="mt-1 font-mono" /></div>
						<div><Label for="bk-b2-key">{i18n.t('backups.applicationKey')}</Label><Input id="bk-b2-key" type="password" bind:value={newB2Key} class="mt-1 font-mono" /></div>
					</div>
					<p class="text-xs text-muted-foreground">{i18n.t('backups.b2Help')}</p>
				{/if}

				{#if newTargetType === 'rest' || newTargetType === 's3' || newTargetType === 'b2'}
					<div>
						<Label for="bk-cacert">{i18n.t('backups.trustedCa')} <span class="text-xs font-normal text-muted-foreground">{i18n.t('backups.optional')}</span></Label>
						<textarea id="bk-cacert" bind:value={newTrustedCacert}
							placeholder={'-----BEGIN CERTIFICATE-----\nMIID…\n-----END CERTIFICATE-----'}
							rows="5"
							class="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs"></textarea>
						<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.trustedCaHelp')}</p>
					</div>
				{/if}

				<div>
					<Label for="bk-pass">{i18n.t('backups.encryptionPassword')} {#if !newPassword && createTried}<span class="text-xs font-normal text-warning-foreground">{i18n.t('backups.required')}</span>{/if}</Label>
					<Input id="bk-pass" type="password" bind:value={newPassword} placeholder={i18n.t('backups.encryptionPasswordPlaceholder')} class="mt-1 {requiredFieldCls(!newPassword, createTried)}" />
					<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.encryptionPasswordHelp')}</p>
				</div>

				<div>
					<Label>{i18n.t('backups.schedule')}</Label>
					<div class="mt-1 flex w-fit rounded-md border border-border text-xs">
						{#each [['hourly', 'backups.schedHourly'], ['daily', 'backups.schedDaily'], ['weekly', 'backups.schedWeekly'], ['custom', 'backups.schedCustom']] as [val, labelKey]}
							<button onclick={() => applySchedulePreset(val as typeof schedulePreset)}
								class="px-3 py-1.5 font-medium transition-colors first:rounded-l-md last:rounded-r-md {schedulePreset === val ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}"
							>{i18n.t(labelKey)}</button>
						{/each}
					</div>
					{#if schedulePreset === 'custom'}
						<Input bind:value={newSchedule} placeholder={i18n.t('backups.schedulePlaceholder')} class="mt-2 max-w-md font-mono" />
						<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.scheduleHelp')}</p>
					{:else if newSchedule}
						<p class="mt-2 text-xs text-muted-foreground font-mono">{newSchedule}</p>
					{/if}
				</div>

				<div>
					<Label>{i18n.t('backups.retention')}</Label>
					<div class="mt-1 grid grid-cols-5 gap-3">
						<div><label for="bk-kl" class="text-xs text-muted-foreground">{i18n.t('backups.keepLast')}</label><Input id="bk-kl" type="number" bind:value={newKeepLast} class="mt-1" /></div>
						<div><label for="bk-kd" class="text-xs text-muted-foreground">{i18n.t('backups.keepDaily')}</label><Input id="bk-kd" type="number" bind:value={newKeepDaily} class="mt-1" /></div>
						<div><label for="bk-kw" class="text-xs text-muted-foreground">{i18n.t('backups.keepWeekly')}</label><Input id="bk-kw" type="number" bind:value={newKeepWeekly} class="mt-1" /></div>
						<div><label for="bk-km" class="text-xs text-muted-foreground">{i18n.t('backups.keepMonthly')}</label><Input id="bk-km" type="number" bind:value={newKeepMonthly} class="mt-1" /></div>
						<div><label for="bk-ky" class="text-xs text-muted-foreground">{i18n.t('backups.keepYearly')}</label><Input id="bk-ky" type="number" bind:value={newKeepYearly} class="mt-1" /></div>
					</div>
				</div>

				<!-- Stays enabled so clicking Create triggers the amber decoration
				     on whichever required field is missing. The handler validates
				     before calling the server. -->
				<Button onclick={createProfile}>{i18n.t('common.create')}</Button>
			</CardContent>
		</Card>
	{/if}

	<div class="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
		<div class="space-y-4">
	{#if loading}
		<p class="text-muted-foreground">{i18n.t('backups.loading')}</p>
	{:else if profiles.length === 0 && !showCreate}
		<!-- First-run empty state: what a backup profile is, why it matters, and
		     the primary action. The toolbar button above stays for repeat use. -->
		<Card>
			<CardContent class="py-6">
				<div class="empty">
					<span class="empty-icon"><Archive size={20} aria-hidden="true" /></span>
					<h2 class="empty-title">{i18n.t('onboarding.empty.backups.title')}</h2>
					<p class="empty-text">{i18n.t('onboarding.empty.backups.body')}</p>
					<p class="meta">{i18n.t('onboarding.empty.backups.hint')}</p>
					{#if canOperateBackups}
						<Button class="mt-2" onclick={() => { showCreate = true; loadSourceData(); }}>
							{i18n.t('onboarding.empty.backups.action')}
						</Button>
					{/if}
				</div>
			</CardContent>
		</Card>
	{:else}
		<div class="space-y-3">
			{#each profiles as profile}
				{@const canManageProfile = canOperateBackups && (isAdmin || !profileHasSystemSources(profile))}
				{@const profileSchedule = profile.schedule?.trim()}
				{@const verification = verificationFor(profile)}
				<Card>
					<CardContent class="pt-4 pb-4">
						<div class="flex items-start justify-between">
							<div>
								<div class="flex items-center gap-2">
									<span class="font-semibold">{profile.name}</span>
									<Badge variant={profile.repo_initialized ? 'default' : 'secondary'} class="text-[0.6rem]">
										{profile.repo_initialized ? i18n.t('backups.ready') : i18n.t('backups.notInitialized')}
									</Badge>
									{#if activeJobs[profile.id]}
										{@const job = activeJobs[profile.id]}
										<Badge variant="outline" class="text-[0.6rem] animate-pulse">
											{job.kind === 'init_repo' ? i18n.t('backups.jobInitializing') : job.kind === 'run_backup' ? i18n.t('backups.jobBackingUp') : job.kind === 'restore' ? i18n.t('backups.jobRestoring') : job.kind === 'verify' ? i18n.t('backups.verifying') : i18n.t('backups.jobChecking')}
										</Badge>
										{#if (job.kind === 'restore' || job.kind === 'verify') && job.progress_fraction != null}
											<div class="bg-muted h-1.5 w-24 overflow-hidden rounded">
												<div class="bg-primary h-full" style="width: {Math.round((job.progress_fraction ?? 0) * 100)}%"></div>
											</div>
										{/if}
									{/if}
									{#if profileSchedule}
										{@const scheduleEntry = scheduleEntries[profile.id]}
										<Badge variant="outline" class="text-[0.6rem]">{describeSchedule(profileSchedule)}</Badge>
										{#if scheduleEntry?.next_run_at}
											<span class="text-[0.6rem] text-muted-foreground">{i18n.t('backups.nextRun', { time: formatScheduleTimestamp(scheduleEntry.next_run_at) })}</span>
										{:else if scheduleEntry?.schedule_error}
											<span class="text-[0.6rem] text-destructive-foreground">{i18n.t('backups.invalidSchedule')}</span>
										{/if}
									{:else}
										<Badge variant="secondary" class="text-[0.6rem]">{i18n.t('backups.manual')}</Badge>
									{/if}
								</div>
								<div class="mt-1 text-xs text-muted-foreground font-mono">{targetSummary(profile.target)}</div>
								<div class="mt-0.5 text-xs text-muted-foreground">{profile.sources.join(', ')}</div>
								<div class="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
									{#if snapshotCounts[profile.id] != null}
										<span>{i18n.t(snapshotCounts[profile.id] === 1 ? 'backups.snapshotOne' : 'backups.snapshotMany', { count: snapshotCounts[profile.id] })}</span>
									{/if}
									{#if profile.last_run?.bytes_added != null}
										<span>{i18n.t('backups.lastAdded', { bytes: formatBytes(profile.last_run.bytes_added) })}</span>
									{/if}
									{#if profile.last_run?.files_new != null || profile.last_run?.files_changed != null}
										<span>{i18n.t('backups.changes', { filesNew: profile.last_run.files_new ?? 0, filesChanged: profile.last_run.files_changed ?? 0 })}</span>
									{/if}
								</div>
								{#if profile.last_run}
									<div class="mt-1 text-xs {profile.last_run.success ? 'text-success-foreground' : 'text-destructive-foreground'}">
										{i18n.t('backups.lastRun', {
											status: i18n.t(profile.last_run.success ? 'backups.statusSuccess' : 'backups.statusFailed'),
											time: formatRunTimestamp(profile.last_run.timestamp),
											secs: profile.last_run.duration_secs,
										})}
									</div>
									{#if !profile.last_run.success}
										{@const diagnosis = diagnoseFailure(profile.last_run.message)}
										<div class="mt-2 max-w-3xl space-y-1 rounded-md border border-destructive/40 bg-destructive/10 p-2">
											<div class="text-xs font-semibold text-destructive-foreground">{i18n.t('backups.failureTitle')}</div>
											<p class="text-xs text-muted-foreground">{i18n.t(diagnosis.hintKey)}</p>
											<pre class="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-xs">{diagnosis.raw}</pre>
											<Button size="xs" variant="outline" onclick={() => retryFailure(profile.id, 'run')}>{i18n.t('backups.retry')}</Button>
										</div>
									{/if}
								{/if}
								{#if verification}
									{@const verifyBadge = verificationBadge(verification.state)}
									{#if verifyBadge}
										<div class="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
											<Badge variant={verifyBadge.variant} class="text-[0.6rem] {verifyBadge.className}" title={verification.summary}>
												{i18n.t(verifyBadge.labelKey)}
											</Badge>
											<span class="text-muted-foreground">{i18n.t('backups.lastVerified', { time: formatRunTimestamp(verification.verified_at) })}</span>
											{#if verifyBadge.loud}
												<span class="font-semibold text-destructive-foreground">{i18n.t('backups.verifyFailureBanner')}</span>
											{/if}
											<Button size="xs" variant="outline" onclick={() => viewVerifyProfile = profile}>{i18n.t('backups.verifyReport')}</Button>
										</div>
									{/if}
								{/if}
							</div>
							<div class="flex flex-wrap justify-end gap-2">
								{#if profile.last_run || activeJobs[profile.id]?.kind === 'run_backup'}
									<Button size="xs" variant="outline" onclick={() => openRunLogs(profile)}>{i18n.t('backups.logs')}</Button>
								{/if}
								{#if canManageProfile}
								{#if !profile.repo_initialized}
									<Button size="xs" onclick={() => initRepo(profile.id)} disabled={activeJobs[profile.id] !== undefined}>
										{i18n.t(activeJobs[profile.id] ? 'backups.initRepoBusy' : 'backups.initRepo')}
									</Button>
								{:else}
									<Button size="xs" variant="secondary" onclick={() => runBackup(profile.id)}
										disabled={activeJobs[profile.id] !== undefined}>
										{i18n.t(activeJobs[profile.id]?.kind === 'run_backup' ? 'backups.running' : 'backups.runNow')}
									</Button>
									<Button size="xs" variant="secondary" onclick={() => loadSnapshots(profile.id)}>{i18n.t('backups.snapshots')}</Button>
									{#if profile.last_run?.snapshot_id}
										<Button
											size="xs"
											variant="secondary"
											onclick={() => {
												const snapshotId = profile.last_run?.snapshot_id;
												if (snapshotId) openBrowse(profile.id, snapshotId);
											}}
										>
											{i18n.t('backups.browse')}
										</Button>
									{/if}
									<Button size="xs" variant="secondary" onclick={() => checkRepo(profile.id)} disabled={activeJobs[profile.id] !== undefined}>
										{i18n.t(activeJobs[profile.id]?.kind === 'check_repo' ? 'backups.jobChecking' : 'backups.check')}
									</Button>
									<Button size="xs" variant="secondary" onclick={() => verifyProfile(profile.id)} disabled={activeJobs[profile.id] !== undefined}>
										{i18n.t(activeJobs[profile.id]?.kind === 'verify' ? 'backups.verifying' : 'backups.verify')}
									</Button>
								{/if}
				<Button size="xs" variant="secondary" onclick={() => startEdit(profile)} disabled={activeJobs[profile.id] !== undefined}>{i18n.t('backups.edit')}</Button>
				<Button size="xs" variant="destructive" onclick={() => deleteProfile(profile.id)} disabled={activeJobs[profile.id] !== undefined}>{i18n.t('common.delete')}</Button>
								{:else if profileHasSystemSources(profile)}
									<Badge variant="secondary" class="text-[0.6rem]">{i18n.t('backups.adminRequired')}</Badge>
								{/if}
							</div>
						</div>
						{#if editId === profile.id}
							<div class="mt-4 border-t border-border pt-4 space-y-3">
								<div class="grid grid-cols-2 gap-3">
									<div>
										<Label>{i18n.t('backups.name')}</Label>
										<Input bind:value={editName} class="mt-1" />
									</div>
									<div>
										<Label>{i18n.t('backups.sourcesCommaSep')}</Label>
										<div class="mt-1 flex gap-2">
											<Input bind:value={editSources} class="font-mono" />
											<Button variant="outline" size="sm" onclick={() => { editPickerOpen = true; }} title={i18n.t('backups.browseTitle')}>
												<FolderOpen size={14} />
											</Button>
										</div>
									</div>
								</div>

								<div>
									<Label>{i18n.t('backups.target')}</Label>
									<div class="mt-1 flex w-fit rounded-md border border-border text-xs">
										{#each ['local', 's3', 'sftp', 'rest', 'b2'] as t}
											<button onclick={() => editTargetType = t as typeof editTargetType}
												class="px-3 py-1.5 font-medium transition-colors first:rounded-l-md last:rounded-r-md {editTargetType === t ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}"
											>{t.toUpperCase()}</button>
										{/each}
									</div>
									{#if profile.repo_initialized}
										<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.repoInitializedNotice')}</p>
									{/if}
								</div>

								{#if editTargetType === 'local'}
									<div>
										<Label for="ed-local-path">{i18n.t('backups.path')}</Label>
										<Input id="ed-local-path" bind:value={editLocalPath} placeholder="/fs/first/backups" class="mt-1 font-mono" />
									</div>
								{:else if editTargetType === 's3'}
									<div class="grid grid-cols-2 gap-3">
										<div><Label for="ed-s3-ep">{i18n.t('backups.endpoint')}</Label><Input id="ed-s3-ep" bind:value={editS3Endpoint} placeholder={i18n.t('backups.placeholderS3Endpoint')} class="mt-1 font-mono" /></div>
										<div><Label for="ed-s3-rg">{i18n.t('backups.region')}</Label><Input id="ed-s3-rg" bind:value={editS3Region} placeholder={i18n.t('backups.placeholderS3Region')} class="mt-1 font-mono" /></div>
										<div><Label for="ed-s3-bk">{i18n.t('backups.bucket')}</Label><Input id="ed-s3-bk" bind:value={editS3Bucket} placeholder={i18n.t('backups.placeholderS3Bucket')} class="mt-1 font-mono" /></div>
										<div><Label for="ed-s3-key">{i18n.t('backups.accessKey')}</Label><Input id="ed-s3-key" bind:value={editS3Key} class="mt-1 font-mono" /></div>
										<div class="col-span-2">
											<Label for="ed-s3-sec">{i18n.t('backups.secretKey')}</Label>
											<Input id="ed-s3-sec" type="password" bind:value={editS3Secret} placeholder={i18n.t('backups.keepExisting')} class="mt-1 font-mono" />
										</div>
									</div>
								{:else if editTargetType === 'sftp'}
									<div class="grid grid-cols-4 gap-3">
										<div><Label for="ed-sftp-h">{i18n.t('backups.host')}</Label><Input id="ed-sftp-h" bind:value={editSftpHost} placeholder={i18n.t('backups.placeholderSftpHost')} class="mt-1 font-mono" /></div>
										<div><Label for="ed-sftp-port">{i18n.t('backups.port')}</Label><Input id="ed-sftp-port" type="number" bind:value={editSftpPort} placeholder="22" class="mt-1 font-mono" /></div>
										<div><Label for="ed-sftp-u">{i18n.t('backups.user')}</Label><Input id="ed-sftp-u" bind:value={editSftpUser} placeholder={i18n.t('backups.placeholderSftpUser')} class="mt-1 font-mono" /></div>
										<div><Label for="ed-sftp-p">{i18n.t('backups.path')}</Label><Input id="ed-sftp-p" bind:value={editSftpPath} placeholder="/backups/atnas" class="mt-1 font-mono" /></div>
									</div>
								{:else if editTargetType === 'rest'}
									<div>
										<Label for="ed-rest">{i18n.t('backups.restUrl')}</Label>
										<Input id="ed-rest" bind:value={editRestUrl} placeholder="https://rest-server:8000/atnas" class="mt-1 font-mono" />
									</div>
									<div class="grid grid-cols-2 gap-3">
										<div><Label for="ed-rest-user">{i18n.t('backups.username')}</Label><Input id="ed-rest-user" bind:value={editRestUser} placeholder={i18n.t('backups.placeholderRestUser')} class="mt-1 font-mono" /></div>
										<div>
											<Label for="ed-rest-pass">{i18n.t('backups.password')}</Label>
											<Input id="ed-rest-pass" type="password" bind:value={editRestPassword} placeholder={i18n.t('backups.keepExisting')} class="mt-1 font-mono" />
										</div>
									</div>
								{:else if editTargetType === 'b2'}
									<div class="grid grid-cols-2 gap-3">
										<div><Label for="ed-b2-bk">{i18n.t('backups.bucketName')}</Label><Input id="ed-b2-bk" bind:value={editB2Bucket} class="mt-1 font-mono" /></div>
										<div><Label for="ed-b2-bkid">{i18n.t('backups.bucketId')}</Label><Input id="ed-b2-bkid" bind:value={editB2BucketId} class="mt-1 font-mono" /></div>
										<div><Label for="ed-b2-id">{i18n.t('backups.applicationKeyId')}</Label><Input id="ed-b2-id" bind:value={editB2Id} class="mt-1 font-mono" /></div>
										<div>
											<Label for="ed-b2-key">{i18n.t('backups.applicationKey')}</Label>
											<Input id="ed-b2-key" type="password" bind:value={editB2Key} placeholder={i18n.t('backups.keepExisting')} class="mt-1 font-mono" />
										</div>
									</div>
									<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.b2EditHelp')}</p>
								{/if}

								{#if editTargetType === 'rest' || editTargetType === 's3' || editTargetType === 'b2'}
									<div>
										<Label for="ed-cacert">{i18n.t('backups.trustedCa')} <span class="text-xs font-normal text-muted-foreground">{i18n.t('backups.optional')}</span></Label>
										<textarea id="ed-cacert" bind:value={editTrustedCacert}
											placeholder={'-----BEGIN CERTIFICATE-----\nMIID…\n-----END CERTIFICATE-----'}
											rows="5"
											class="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs"></textarea>
										<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.trustedCaEditHelp')}</p>
									</div>
								{/if}

								<div>
									<Label>{i18n.t('backups.schedule')}</Label>
									<div class="mt-1 flex w-fit rounded-md border border-border text-xs">
									{#each [['hourly', 'backups.schedHourly'], ['daily', 'backups.schedDaily'], ['weekly', 'backups.schedWeekly'], ['custom', 'backups.schedCustom']] as [val, labelKey]}
											<button onclick={() => applyEditSchedulePreset(val as SchedulePreset)}
												class="px-3 py-1.5 font-medium transition-colors first:rounded-l-md last:rounded-r-md {editSchedulePreset === val ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}"
											>{i18n.t(labelKey)}</button>
										{/each}
									</div>
									{#if editSchedulePreset === 'custom'}
										<Input bind:value={editSchedule} placeholder={i18n.t('backups.schedulePlaceholder')} class="mt-2 max-w-md font-mono" />
										<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.scheduleHelp')}</p>
									{:else if editSchedule}
										<p class="mt-2 text-xs text-muted-foreground font-mono">{editSchedule}</p>
									{/if}
								</div>
								<div>
									<Label>{i18n.t('backups.encryptionPassword')}</Label>
									<Input type="password" bind:value={editPassword} placeholder={i18n.t('backups.keepExisting')} class="mt-1 max-w-md" />
								</div>
								<div>
									<Label>{i18n.t('backups.retention')}</Label>
									<div class="mt-1 grid grid-cols-5 gap-3">
										<div><label for="ed-kl" class="text-xs text-muted-foreground">{i18n.t('backups.keepLast')}</label><Input id="ed-kl" type="number" bind:value={editKeepLast} class="mt-1" /></div>
										<div><label for="ed-kd" class="text-xs text-muted-foreground">{i18n.t('backups.keepDaily')}</label><Input id="ed-kd" type="number" bind:value={editKeepDaily} class="mt-1" /></div>
										<div><label for="ed-kw" class="text-xs text-muted-foreground">{i18n.t('backups.keepWeekly')}</label><Input id="ed-kw" type="number" bind:value={editKeepWeekly} class="mt-1" /></div>
										<div><label for="ed-km" class="text-xs text-muted-foreground">{i18n.t('backups.keepMonthly')}</label><Input id="ed-km" type="number" bind:value={editKeepMonthly} class="mt-1" /></div>
										<div><label for="ed-ky" class="text-xs text-muted-foreground">{i18n.t('backups.keepYearly')}</label><Input id="ed-ky" type="number" bind:value={editKeepYearly} class="mt-1" /></div>
									</div>
								</div>
								<div>
									<Label for="ed-immutable">{i18n.t('backups.protection')}</Label>
									<div class="mt-1 flex flex-wrap items-end gap-3">
										<div>
											<label for="ed-immutable" class="text-xs text-muted-foreground">{i18n.t('backups.protectionDays')}</label>
											<Input id="ed-immutable" type="number" min="1" max="3650" bind:value={editImmutableDays} placeholder={i18n.t('backups.protectionKeep')} class="mt-1 w-32" />
										</div>
										<p class="text-xs text-muted-foreground">
											{#if typeof profile.immutable_until === 'number' && profile.immutable_until * 1000 > Date.now()}
												{i18n.t('backups.protectionActive', { when: formatDateTime(profile.immutable_until * 1000) })}
											{:else}
												{i18n.t('backups.protectionNone')}
											{/if}
										</p>
									</div>
									<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.protectionHint')}</p>
								</div>
								<div class="flex gap-2">
									<Button size="sm" onclick={saveEdit} disabled={activeJobs[profile.id] !== undefined}>{i18n.t('common.save')}</Button>
									<Button size="sm" variant="secondary" onclick={() => editId = null}>{i18n.t('common.cancel')}</Button>
								</div>
							</div>
						{/if}
					</CardContent>
				</Card>
			{/each}
		</div>
	{/if}
		</div>

		<!--
			The two timelines. Both are derived from data this view already
			reads: the persisted `last_run` + engine job registry for history,
			and `backup.snapshots` for restore points. No new RPC, no second
			scheduler.
		-->
		<aside class="space-y-4">
			<Card>
				<CardContent class="space-y-3 pt-4 pb-4">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<h2 class="flex items-center gap-1.5 text-sm font-semibold">
							<HistoryIcon size={14} aria-hidden="true" />
							{i18n.t('backups.historySectionTitle')}
						</h2>
						<Button size="xs" variant="ghost" onclick={() => void refresh()}>{i18n.t('backups.refresh')}</Button>
					</div>
					{#if historyView.length === 0}
						<p class="text-sm text-muted-foreground">{i18n.t('backups.historyEmpty')}</p>
					{:else}
						<ol class="relative space-y-3 border-l border-border pl-4">
							{#each historyView.slice(0, historyLimit) as entry (entry.id)}
								<li class="relative space-y-1">
									<span
										class="absolute -left-[1.32rem] top-1.5 h-2 w-2 rounded-full {entry.status === 'failed' ? 'bg-destructive' : entry.status === 'ok' ? 'bg-primary' : 'bg-muted-foreground'}"
										aria-hidden="true"
									></span>
									<div class="flex flex-wrap items-center gap-2 text-xs">
										<span class="font-medium">{jobKindLabelKey(entry.kind) ? i18n.t(jobKindLabelKey(entry.kind) as string) : entry.kind}</span>
										<Badge variant={entry.status === 'failed' ? 'destructive' : entry.status === 'ok' ? 'secondary' : 'outline'}>
											{i18n.t(`backups.historyStatus.${entry.status}`)}
										</Badge>
									</div>
									<div class="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
										<span>{entry.profileName}</span>
										{#if entry.at > 0}<span>{formatUnixTimestamp(entry.at)}</span>{/if}
										{#if entry.durationSecs != null}<span>{i18n.t('backups.historyDuration', { secs: entry.durationSecs })}</span>{/if}
									</div>
									{#if entry.message}
										<p class="line-clamp-2 break-words text-xs text-muted-foreground">{entry.message}</p>
									{/if}
									{#if entry.snapshotId || entry.retry}
										<div class="flex flex-wrap gap-2 pt-0.5">
											{#if entry.snapshotId}
												<Button size="xs" variant="outline" onclick={() => openBrowse(entry.profileId, entry.snapshotId as string)}>{i18n.t('backups.browse')}</Button>
											{/if}
											{#if entry.retry}
												<Button size="xs" variant="outline" onclick={() => retryFailure(entry.profileId, entry.retry as RetryKind)}>{i18n.t('backups.retry')}</Button>
											{/if}
										</div>
									{/if}
								</li>
							{/each}
						</ol>
						{#if historyView.length > historyLimit}
							<Button size="xs" variant="ghost" onclick={() => (historyLimit += 8)}>{i18n.t('backups.showMore')}</Button>
						{/if}
					{/if}
				</CardContent>
			</Card>

			<Card>
				<CardContent class="space-y-3 pt-4 pb-4">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<h2 class="flex items-center gap-1.5 text-sm font-semibold">
							<HistoryIcon size={14} aria-hidden="true" />
							{i18n.t('backups.restorePointsTitle')}
						</h2>
						<p class="meta">{i18n.t('backups.restorePointsHint')}</p>
					</div>
					{#if restorePointsView.length === 0}
						<p class="text-sm text-muted-foreground">{i18n.t('backups.noSnapshots')}</p>
					{:else}
						<ol class="relative space-y-3 border-l border-border pl-4">
							{#each restorePointsView.slice(0, restorePointLimit) as point (point.id)}
								<li class="relative space-y-1">
									<span class="absolute -left-[1.32rem] top-1.5 h-2 w-2 rounded-full bg-primary" aria-hidden="true"></span>
									<div class="flex flex-wrap items-center gap-2 text-xs">
										<span class="font-medium">{point.profileName}</span>
										<span class="text-muted-foreground">{formatRunTimestamp(point.time)}</span>
									</div>
									<div class="truncate font-mono text-xs text-muted-foreground" title={point.hostname}>{point.paths.join(', ')}</div>
									<div class="flex flex-wrap gap-2 pt-0.5">
										<Button size="xs" variant="secondary" onclick={() => openBrowse(point.profileId, point.snapshotId)}>{i18n.t('backups.browse')}</Button>
										<Button size="xs" variant="outline" onclick={() => openRestore(point.profileId, point.snapshot)}>{i18n.t('backups.restore')}</Button>
									</div>
								</li>
							{/each}
						</ol>
						{#if restorePointsView.length > restorePointLimit}
							<Button size="xs" variant="ghost" onclick={() => (restorePointLimit += 6)}>{i18n.t('backups.showMore')}</Button>
						{/if}
					{/if}
				</CardContent>
			</Card>
		</aside>
	</div>
</div>

<!-- Backup profile history modal -->
<Dialog.Root open={viewRunLogProfile !== null} onOpenChange={(open) => { if (!open) closeRunLogs(); }}>
	<Dialog.Content class="flex max-h-[75vh] w-[92vw] max-w-4xl flex-col gap-0 bg-card p-0">
		<Dialog.Header class="border-b border-border px-4 py-3 pr-12">
			<Dialog.Title class="text-sm">{i18n.t('backups.historyTitle')}</Dialog.Title>
			<Dialog.Description class="text-xs">
				{#if viewRunLogProfile && activeJobs[viewRunLogProfile.id]?.kind === 'run_backup'}
					{i18n.t('backups.historyInProgress', { name: viewRunLogProfile.name })}
				{:else if viewRunLogProfile?.last_run}
					{i18n.t('backups.historyFinished', {
						name: viewRunLogProfile.name,
						time: formatRunTimestamp(viewRunLogProfile.last_run.timestamp),
						status: i18n.t(viewRunLogProfile.last_run.success ? 'backups.statusSucceeded' : 'backups.statusFailed'),
						secs: viewRunLogProfile.last_run.duration_secs,
					})}
				{/if}
			</Dialog.Description>
		</Dialog.Header>
		<div class="min-h-0 flex-1 overflow-auto p-4">
			<div class="mb-3 flex justify-end">
				<Button size="xs" variant="secondary" disabled={runLogLoading} onclick={loadRunLogs}>
					{runLogLoading ? i18n.t('backups.loading') : i18n.t('backups.refresh')}
				</Button>
			</div>
			{#if runLogLoading && !runLogOutput}
				<p class="text-sm text-muted-foreground">{i18n.t('backups.loadingLogs')}</p>
			{:else}
				<pre class="min-h-32 whitespace-pre-wrap break-words rounded-md bg-black/40 p-4 font-mono text-xs leading-relaxed text-foreground">{runLogOutput}</pre>
			{/if}
		</div>
	</Dialog.Content>
</Dialog.Root>

<!-- Snapshots modal -->
<Dialog.Root open={viewSnapshotsId !== null} onOpenChange={(open) => { if (!open) viewSnapshotsId = null; }}>
	<Dialog.Content class="flex max-h-[70vh] w-[90vw] max-w-3xl flex-col gap-0 bg-card p-0">
		<Dialog.Header class="border-b border-border px-4 py-3 pr-12">
			<Dialog.Title class="text-sm">{i18n.t('backups.snapshots')}</Dialog.Title>
		</Dialog.Header>
		<div class="flex-1 overflow-auto p-4">
			{#if snapshotsLoading}
				<p class="text-sm text-muted-foreground">{i18n.t('backups.loading')}</p>
			{:else if snapshots.length === 0}
				<p class="text-sm text-muted-foreground">{i18n.t('backups.noSnapshots')}</p>
			{:else}
				<table class="w-full text-sm">
					<thead>
						<tr class="border-b border-border text-xs text-muted-foreground">
							<th class="p-2 text-left">{i18n.t('backups.colId')}</th>
							<th class="p-2 text-left">{i18n.t('backups.colTime')}</th>
							<th class="p-2 text-left">{i18n.t('backups.colHost')}</th>
							<th class="p-2 text-left">{i18n.t('backups.colPaths')}</th>
							<th class="p-2 text-left"></th>
						</tr>
					</thead>
					<tbody>
						{#each snapshots as snap}
							<tr class="border-b border-border/50">
								<td class="p-2 font-mono text-xs">{snap.id.slice(0, 8)}</td>
								<td class="p-2 text-xs">{snap.time.slice(0, 19).replace('T', ' ')}</td>
								<td class="p-2 text-xs">{snap.hostname}</td>
								<td class="p-2 text-xs text-muted-foreground">{snap.paths.join(', ')}</td>
								<td class="p-2 text-right">
									<Button
										size="xs"
										variant="secondary"
										disabled={viewSnapshotsId !== null && activeJobs[viewSnapshotsId] !== undefined}
										onclick={() => { if (viewSnapshotsId) openRestore(viewSnapshotsId, snap); }}
									>
										{i18n.t('backups.restore')}
									</Button>
									<Button
										size="xs"
										variant="outline"
										onclick={() => { if (viewSnapshotsId) openBrowse(viewSnapshotsId, snap.id); }}
									>
										{i18n.t('backups.browse')}
									</Button>
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			{/if}
		</div>
	</Dialog.Content>
</Dialog.Root>

<!-- Restore dialog -->
<Dialog.Root open={restoreSnapshot !== null} onOpenChange={(open) => { if (!open) closeRestore(); }}>
	<Dialog.Content class="max-w-[32rem]">
		<Dialog.Header>
			<Dialog.Title>{i18n.t('backups.restoreTitle')}</Dialog.Title>
			<Dialog.Description class="text-xs">
				{#if restoreSnapshot}
					{i18n.t('backups.restoreBody', {
						id: restoreSnapshot.id.slice(0, 8),
						time: restoreSnapshot.time.slice(0, 19).replace('T', ' '),
					})}
				{/if}
			</Dialog.Description>
		</Dialog.Header>

		<div>
			<Label for="restore-fs">{i18n.t('backups.destinationFilesystem')}</Label>
			<select id="restore-fs" class="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" bind:value={restoreFs}>
				{#each filesystems.filter(f => f.mounted) as fs}
					<option value={fs.name}>{fs.name}</option>
				{/each}
			</select>
		</div>

		<div>
			<Label for="restore-subpath">{i18n.t('backups.subfolder')} <span class="text-xs font-normal text-muted-foreground">{i18n.t('backups.optional')}</span></Label>
			<Input id="restore-subpath" bind:value={restoreSubpath} placeholder={i18n.t('backups.placeholderRestoreSubpath')} class="mt-1 font-mono" />
			<p class="mt-1 text-xs text-muted-foreground font-mono">
				{i18n.t('backups.destinationPath', { path: `/fs/${restoreFs || '<fs>'}${restoreSubpath ? '/' + restoreSubpath.replace(/^\/+/, '') : ''}` })}
			</p>
		</div>

		<label class="flex items-center gap-2 text-sm">
			<input type="checkbox" bind:checked={restoreAllowOverwrite} class="rounded border-input" />
			{i18n.t('backups.overwrite')}
		</label>

		<Dialog.Footer>
			<Button variant="secondary" size="sm" onclick={closeRestore}>{i18n.t('common.cancel')}</Button>
			<Button size="sm" disabled={!restoreFs} onclick={startRestore}>{i18n.t('backups.restore')}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<!-- Backup verification report dialog -->
<Dialog.Root open={viewVerifyProfile !== null} onOpenChange={(open) => { if (!open) viewVerifyProfile = null; }}>
	<Dialog.Content class="flex max-h-[80vh] w-[92vw] max-w-3xl flex-col gap-0 bg-card p-0">
		<Dialog.Header class="border-b border-border px-4 py-3 pr-12">
			<Dialog.Title class="text-sm">{i18n.t('backups.verifyTitle')}</Dialog.Title>
			<Dialog.Description class="text-xs">
				{#if viewVerifyProfile}
					{viewVerifyProfile.name}
				{/if}
			</Dialog.Description>
		</Dialog.Header>
		{#if viewVerifyProfile}
			{@const verifyRecord = verificationFor(viewVerifyProfile)}
			{@const verifyReport = verifyReports[viewVerifyProfile.id] ?? null}
			<div class="min-h-0 flex-1 space-y-3 overflow-auto p-4">
				{#if verifyRecord}
					{@const reportBadge = verificationBadge(verifyRecord.state)}
					{#if reportBadge}
						<div class="flex flex-wrap items-center gap-2">
							<Badge variant={reportBadge.variant} class="text-[0.65rem] {reportBadge.className}">
								{i18n.t(reportBadge.labelKey)}
							</Badge>
							<span class="text-xs text-muted-foreground">{i18n.t('backups.lastVerified', { time: formatRunTimestamp(verifyRecord.verified_at) })}</span>
							{#if verifyRecord.snapshot_id}
								<span class="font-mono text-xs text-muted-foreground">{i18n.t('backups.verifySnapshot', { id: verifyRecord.snapshot_id.slice(0, 8) })}</span>
							{/if}
						</div>
						{#if reportBadge.loud}
							<div class="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm font-semibold text-destructive-foreground">
								{i18n.t('backups.verifyFailureBanner')}
							</div>
						{/if}
						<p class="break-words text-sm">{verifyRecord.summary}</p>
						<p class="text-xs text-muted-foreground">
							{i18n.t('backups.verifyCounts', {
								sampled: verifyRecord.files_sampled,
								total: verifyRecord.files_in_snapshot,
								compared: verifyRecord.files_compared,
								matched: verifyRecord.files_matched,
								mismatched: verifyRecord.files_mismatched,
							})}
						</p>
						{#if verifyReport}
							<p class="text-xs text-muted-foreground">
								{i18n.t('backups.verifyBounds', {
									files: verifyReport.bounds.max_files,
									bytes: formatBytes(verifyReport.bounds.max_bytes),
									seconds: verifyReport.bounds.max_seconds,
								})}
							</p>
							{#if verifyReport.sample}
								<p class="text-xs text-muted-foreground">
									{i18n.t('backups.verifySampleNote', {
										files: verifyReport.bounds.max_files,
										bytes: formatBytes(verifyReport.bounds.max_bytes),
										seconds: verifyReport.bounds.max_seconds,
									})}
								</p>
							{/if}
							{#if verifyReport.files_source_changed > 0 || verifyReport.files_source_missing > 0 || verifyReport.files_unmapped > 0 || verifyReport.files_skipped_large > 0}
								<p class="text-xs text-muted-foreground">
									{i18n.t('backups.verifySkipped', {
										changed: verifyReport.files_source_changed,
										missing: verifyReport.files_source_missing,
										unmapped: verifyReport.files_unmapped,
										large: verifyReport.files_skipped_large,
									})}
								</p>
							{/if}
							{#if verifyReport.details.length > 0}
								<div class="space-y-1">
									<div class="text-xs font-semibold">{i18n.t('backups.verifyDetails')}</div>
									{#each verificationDetailRows(verifyReport) as row}
										<div class="flex flex-wrap items-baseline gap-x-2 rounded px-2 py-1 text-xs {isFailureOutcome(row.outcome) ? 'bg-destructive/10 text-destructive-foreground' : 'text-muted-foreground'}">
											<span class="w-24 shrink-0 font-semibold">{i18n.t(verificationOutcomeLabelKey(row.outcome))}</span>
											<span class="break-all font-mono">{row.path}</span>
											<span class="break-words">{row.note}</span>
										</div>
									{/each}
								</div>
							{/if}
						{/if}
					{/if}
				{:else}
					<p class="text-sm text-muted-foreground">{i18n.t('backups.verifyNoReport')}</p>
				{/if}
			</div>
		{/if}
		<Dialog.Footer>
			<Button variant="secondary" size="sm" onclick={() => viewVerifyProfile = null}>{i18n.t('common.close')}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<!-- Browse-a-snapshot dialog: the tree, a multi-select, and a bounded restore -->
<Dialog.Root open={browseProfileId !== null} onOpenChange={(open) => { if (!open) closeBrowse(); }}>
	<Dialog.Content class="flex max-h-[88vh] w-[94vw] max-w-4xl flex-col gap-0 bg-card p-0">
		<Dialog.Header class="border-b border-border px-4 py-3 pr-12">
			<Dialog.Title class="text-sm">{i18n.t('backups.browseSnapshotTitle')}</Dialog.Title>
			<Dialog.Description class="text-xs">
				{#if browseListing}
					{i18n.t('backups.browseSnapshotDescription', { snapshot: browseLabelView })}
				{/if}
			</Dialog.Description>
		</Dialog.Header>
		<div class="min-h-0 flex-1 space-y-3 overflow-auto p-4">
			<div class="flex flex-wrap items-center gap-1 font-mono text-xs">
				{#each browseTrailView as crumb, index (crumb.path)}
					{#if index > 0}<span class="text-muted-foreground">/</span>{/if}
					<Button
						size="xs"
						variant="ghost"
						disabled={crumb.path === (browseListing?.path ?? '') || browseLoading}
						onclick={() => void browsePath(crumb.path)}
					>
						{crumb.name}
					</Button>
				{/each}
			</div>

			<div class="flex flex-wrap items-center gap-2">
				<Button
					size="xs"
					variant="outline"
					disabled={!browseListing?.path || browseLoading}
					onclick={() => { if (browseListing) void browsePath(browseUp(browseListing)); }}
				>
					<FolderOpen size={12} class="mr-1" /> {i18n.t('backups.browseUp')}
				</Button>
				{#if browseLoading}
					<span class="text-xs text-muted-foreground">{i18n.t('backups.browseLoading')}</span>
				{/if}
				{#if browseListing?.truncated}
					<span class="text-xs text-muted-foreground">{i18n.t('backups.browseTruncated')}</span>
				{/if}
			</div>

			{#if browseError}
				<p class="break-words text-sm text-destructive-foreground" role="alert">
					{i18n.t('backups.browseError', { error: browseError })}
				</p>
			{/if}

			<div class="max-h-72 overflow-y-auto rounded-md border border-border">
				{#if browseRowsView.length === 0}
					<p class="p-3 text-sm text-muted-foreground">{i18n.t('backups.browseEmpty')}</p>
				{:else}
					<ul>
						{#each browseRowsView as row (row.path)}
							<li class="flex items-center gap-2 border-b border-border/40 px-2 py-1 last:border-0">
								<Button
									size="xs"
									variant={isSelected(browseSelected, row.path) ? 'default' : 'outline'}
									class="shrink-0"
									aria-pressed={isSelected(browseSelected, row.path)}
									onclick={() => toggleBrowseSelection(row.path)}
								>
									{isSelected(browseSelected, row.path)
										? i18n.t('backups.selectionSelected')
										: i18n.t('backups.selectionSelect')}
								</Button>
								<Button
									variant="ghost"
									class="min-w-0 flex-1 justify-start"
									aria-label={row.is_dir
										? i18n.t('backups.browseOpenFolder', { name: row.name })
										: i18n.t('backups.selectionSelect')}
									onclick={() => activateBrowseRow(row)}
								>
									{#if row.is_dir}
										<FolderOpen size={14} class="mr-2 shrink-0" aria-hidden="true" />
									{/if}
									<span class="truncate font-mono text-xs">{row.name}</span>
									<span class="ml-auto shrink-0 pl-3 text-xs text-muted-foreground">
										{browseRowDetail(row, formatBytes, (seconds) =>
											formatDateTime(new Date(seconds * 1000))
										)}
									</span>
								</Button>
							</li>
						{/each}
					</ul>
				{/if}
			</div>

			<div class="flex flex-wrap items-center gap-2">
				<span class="text-xs text-muted-foreground">
					{i18n.t('backups.selectionCount', { count: selectionCount(browseSelected) })}
				</span>
				{#if browseSelected.length > 0}
					<Button size="xs" variant="outline" onclick={() => (browseSelected = [])}>
						{i18n.t('backups.clearSelection')}
					</Button>
				{/if}
			</div>
			{#if browseSelected.length > 0}
				<ul class="flex flex-wrap gap-1">
					{#each browseSelected as path (path)}
						<li>
							<Button
								size="xs"
								variant="secondary"
								class="font-mono"
								title={i18n.t('backups.selectionRemove')}
								onclick={() => toggleBrowseSelection(path)}
							>
								{path}
							</Button>
						</li>
					{/each}
				</ul>
			{/if}

			<div class="space-y-3 rounded-md border border-border p-3">
				<div>
					<Label for="browse-restore-destination">{i18n.t('backups.restoreDestinationLabel')}</Label>
					<div class="mt-1 flex flex-col gap-2 sm:flex-row">
						<Input
							id="browse-restore-destination"
							bind:value={browseDestination}
							placeholder="/fs/tank/restored"
							class="font-mono"
							disabled={restoreBusy}
							autocomplete="off"
							spellcheck="false"
						/>
						<Button variant="outline" disabled={restoreBusy} onclick={() => (browsePickerOpen = true)}>
							<FolderOpen size={14} class="mr-1" /> {i18n.t('backups.chooseDestination')}
						</Button>
					</div>
					<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.restoreDestinationHint')}</p>
					{#if browseTargetsView.length > 0 && browseDestination}
						<ul class="mt-1 space-y-0.5">
							{#each browseTargetsView as target (target.path)}
								<li class="truncate font-mono text-xs text-muted-foreground">
									{target.destination || target.path}
								</li>
							{/each}
						</ul>
					{/if}
					{#if browseDestinationProblemView}
						<p class="mt-1 text-xs text-destructive-foreground" role="alert">{browseDestinationProblemView}</p>
					{/if}
					{#if browseCollision}
						<p class="mt-1 text-xs text-destructive-foreground" role="alert">
							{i18n.t('backups.restoreSelectionCollision')}
						</p>
					{/if}
				</div>

				<div>
					<span class="text-sm font-medium">{i18n.t('backups.restoreOverwriteLegend')}</span>
					<div class="mt-1 flex flex-wrap gap-2">
						<Button
							size="sm"
							variant={browseOverwrite ? 'outline' : 'default'}
							disabled={restoreBusy}
							onclick={() => (browseOverwrite = false)}
						>
							{i18n.t('backups.overwriteKeep')}
						</Button>
						<Button
							size="sm"
							variant={browseOverwrite ? 'default' : 'outline'}
							disabled={restoreBusy}
							onclick={() => (browseOverwrite = true)}
						>
							{i18n.t('backups.overwriteReplace')}
						</Button>
					</div>
					<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.restoreOverwriteHint')}</p>
				</div>

				<div class="flex flex-wrap items-center gap-2">
					<Button disabled={!browseCanRestore} onclick={() => void startSelectiveRestore()}>
						<RotateCcw size={14} class="mr-1" /> {i18n.t('backups.restoreSelected')}
					</Button>
					{#if browseSelected.length === 0}
						<span class="text-xs text-muted-foreground">{i18n.t('backups.restoreNoSelection')}</span>
					{/if}
				</div>
			</div>

			{#if restoreJob && restoreJob.profile_id === browseProfileId}
				<div class="space-y-2 rounded-md border border-border p-3">
					<div class="flex flex-wrap items-center gap-2">
						<Badge variant={restoreJob.state === 'failed' ? 'destructive' : 'secondary'}>
							{i18n.t(restoreStateLabelKey(restoreJob.state))}
						</Badge>
						{#if isRestoreActive(restoreJob)}
							<span class="text-xs text-muted-foreground">
								{i18n.t('backups.restoreProgress', { percent: restorePercent(restoreJob) })}
							</span>
						{/if}
					</div>
					{#if isRestoreActive(restoreJob)}
						<div class="bg-muted h-1.5 w-full overflow-hidden rounded">
							<div class="bg-primary h-full" style="width: {restorePercent(restoreJob)}%"></div>
						</div>
					{/if}
					{#if restoreJob.progress}
						<pre class="whitespace-pre-wrap break-words font-mono text-xs text-muted-foreground">{restoreJob.progress}</pre>
					{/if}
					{#if restoreError}
						<p class="break-words text-sm text-destructive-foreground" role="status">{restoreError}</p>
					{/if}
				</div>
			{/if}

			{#if restoreReport && restoreJob?.profile_id === browseProfileId}
				<div class="space-y-2 rounded-md border border-border p-3">
					<h3 class="text-sm font-semibold">{i18n.t('backups.restoreReportTitle')}</h3>
					<p class="break-words text-sm">{restoreReport.summary}</p>
					<p class="text-xs text-muted-foreground">
						{i18n.t('backups.restoreReportCounts', {
							restored: restoreReport.files_restored,
							planned: restoreReport.files_planned,
							skipped: restoreReport.files_skipped,
							failed: restoreReport.files_failed,
						})}
					</p>
					{#if restoreReport.partial}
						<p class="text-xs text-muted-foreground">
							{i18n.t('backups.restoreReportPartial', { bound: restoreReport.stopped })}
						</p>
					{/if}
					{#if restoreReport.items.length > 0}
						<ul class="space-y-1">
							{#each restoreReport.items as item (item.path)}
								<li class="flex flex-wrap items-baseline gap-x-2 rounded px-2 py-1 text-xs">
									<Badge variant={restoreItemBadgeVariant(item.state)}>
										{i18n.t(restoreItemLabelKey(item.state))}
									</Badge>
									<span class="break-all font-mono">{item.path}</span>
									<span class="break-words text-muted-foreground">{item.note}</span>
								</li>
							{/each}
						</ul>
					{/if}
					{#if restoreReport.files_failed === 0}
						<a class="text-sm underline" href={filesLink(restoreReport.destination)}>
							{i18n.t('backups.restoreOpenFiles')}
						</a>
					{/if}
				</div>
			{/if}
		</div>
	</Dialog.Content>
</Dialog.Root>

<PathPicker
	open={browsePickerOpen}
	initialPath={browseDestination}
	title={i18n.t('backups.pickDestinationTitle')}
	onPick={(path) => {
		browseDestination = path;
		browsePickerOpen = false;
	}}
	onClose={() => { browsePickerOpen = false; }}
/>

<!--
	The restore-progress floating window.

	It can be minimised or hidden and the ENGINE job keeps running: neither
	control sends an RPC, and the engine exposes no backup cancel RPC to send.
	The only way to stop a restore is to stop the engine (or let it finish),
	which is deliberately outside this surface. The poller that feeds this
	panel is the same C8-gated job poller as the board; hiding the panel does
	not even stop that, because the panel's state is a display choice.
-->
{#if restoreJob && !restorePanelHidden}
	{#if restorePanelMinimised}
		<div
			class="fixed bottom-4 right-4 {Z.popover} flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 shadow-lg"
			data-restore-progress="minimised"
		>
			<Activity size={14} aria-hidden="true" />
			<span class="text-xs font-medium">{i18n.t('backups.restorePanelMinimised')}</span>
			{#if isActiveJob(restoreJob)}
				<span class="text-xs text-muted-foreground">{restorePercent(restoreJob)}%</span>
			{/if}
			<Button
				size="icon-sm"
				variant="ghost"
				aria-label={i18n.t('backups.restorePanelExpand')}
				title={i18n.t('backups.restorePanelExpand')}
				onclick={() => (restorePanelMinimised = false)}
			>
				<ChevronUp size={14} aria-hidden="true" />
			</Button>
		</div>
	{:else}
		<section
			class="fixed bottom-4 right-4 w-[22rem] max-w-[calc(100vw-2rem)] {Z.popover} overflow-hidden rounded-lg border border-border bg-card shadow-xl"
			aria-labelledby="bk-restore-panel-title"
			data-restore-progress="expanded"
		>
			<header class="flex items-start justify-between gap-2 border-b border-border px-3 py-2">
				<div class="min-w-0">
					<h2 id="bk-restore-panel-title" class="text-sm font-semibold">{i18n.t('backups.restorePanelTitle')}</h2>
					<p class="truncate text-xs text-muted-foreground">{profileName(restoreJob.profile_id)}</p>
				</div>
				<div class="flex shrink-0 gap-1">
					<Button
						size="icon-sm"
						variant="ghost"
						aria-label={i18n.t('backups.restorePanelMinimise')}
						title={i18n.t('backups.restorePanelMinimise')}
						onclick={() => (restorePanelMinimised = true)}
					>
						<Minus size={14} aria-hidden="true" />
					</Button>
					<Button
						size="icon-sm"
						variant="ghost"
						aria-label={i18n.t('backups.restorePanelHide')}
						title={i18n.t('backups.restorePanelHide')}
						onclick={() => (restorePanelHidden = true)}
					>
						<EyeOff size={14} aria-hidden="true" />
					</Button>
					{#if !isActiveJob(restoreJob)}
						<!-- Dismiss the finished panel's DISPLAY only. A running job has no
						     close affordance at all: there is no cancel RPC, and a close
						     that looked like one would be a lie. -->
						<Button
							size="icon-sm"
							variant="ghost"
							aria-label={i18n.t('backups.restorePanelDismiss')}
							title={i18n.t('backups.restorePanelDismiss')}
							onclick={dismissRestorePanel}
						>
							<X size={14} aria-hidden="true" />
						</Button>
					{/if}
				</div>
			</header>
			<div class="max-h-[60vh] space-y-2 overflow-auto p-3">
				<div class="flex flex-wrap items-center gap-2">
					<Badge variant={restoreJob.state === 'failed' ? 'destructive' : restoreJob.state === 'succeeded' ? 'secondary' : 'outline'}>
						{i18n.t(restoreStateLabelKey(restoreJob.state))}
					</Badge>
					{#if isActiveJob(restoreJob)}
						<span class="text-xs text-muted-foreground">{i18n.t('backups.jobPercent', { percent: restorePercent(restoreJob) })}</span>
					{/if}
				</div>
				{#if isActiveJob(restoreJob)}
					<div class="bg-muted h-1.5 w-full overflow-hidden rounded" aria-hidden="true">
						<div class="bg-primary h-full" style="width: {restorePercent(restoreJob)}%"></div>
					</div>
				{/if}
				{#if restoreJob.progress}
					<pre class="max-h-24 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-2 font-mono text-xs text-muted-foreground">{restoreJob.progress}</pre>
				{/if}
				{#if restoreError}
					{@const panelFailure = diagnoseFailure(restoreError)}
					<div class="space-y-1 rounded-md border border-destructive/40 bg-destructive/10 p-2">
						<div class="text-xs font-semibold text-destructive-foreground">{i18n.t('backups.failureTitle')}</div>
						<p class="text-xs text-muted-foreground">{i18n.t(panelFailure.hintKey)}</p>
						<pre class="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-xs">{panelFailure.raw}</pre>
						{#if restoreRequest}
							<Button size="xs" variant="outline" onclick={() => void retryRestore()}>{i18n.t('backups.retry')}</Button>
						{/if}
					</div>
				{/if}
				{#if restoreReport}
					<div class="space-y-1 rounded-md border border-border p-2">
						<p class="text-xs font-medium">{i18n.t('backups.restoreReportTitle')}</p>
						<p class="break-words text-xs text-muted-foreground">{restoreReport.summary}</p>
						<p class="text-xs text-muted-foreground">
							{i18n.t('backups.restoreReportCounts', {
								restored: restoreReport.files_restored,
								planned: restoreReport.files_planned,
								skipped: restoreReport.files_skipped,
								failed: restoreReport.files_failed,
							})}
						</p>
						{#if restoreReport.files_failed === 0}
							<a class="text-xs underline" href={filesLink(restoreReport.destination)}>{i18n.t('backups.restoreOpenFiles')}</a>
						{/if}
					</div>
				{/if}
			</div>
			<p class="border-t border-border px-3 py-2 text-xs text-muted-foreground">{i18n.t('backups.restorePanelNote')}</p>
		</section>
	{/if}
{/if}

<!-- Path picker shared by the create form and per-profile edit form. Only one is ever open at a time. -->
<PathPicker
	open={createPickerOpen}
	title={i18n.t('backups.pickSourceTitle')}
	onPick={(path) => {
		newSources = appendPath(newSources, path);
		createPickerOpen = false;
	}}
	onClose={() => { createPickerOpen = false; }}
/>
<PathPicker
	open={editPickerOpen}
	title={i18n.t('backups.pickSourceTitle')}
	onPick={(path) => {
		editSources = appendPath(editSources, path);
		editPickerOpen = false;
	}}
	onClose={() => { editPickerOpen = false; }}
/>
