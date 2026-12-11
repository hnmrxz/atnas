<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { page } from '$app/state';
	import { getClient } from '$lib/client';
	import { withToast } from '$lib/toast.svelte';
	import { confirm } from '$lib/confirm.svelte';
	import { requiredFieldCls } from '$lib/utils';
	import { formatBytes, formatDateTime } from '$lib/format';
	import type { BackupProfile, BackupSnapshot, BackupStatus, BackupJob, BackupScheduleEntry, SecretsStatus, Subvolume, Filesystem, SecureBootReadinessReport, BackupVerification, BackupVerificationRecord, BackupVerifyStatus } from '$lib/types';
	import { verificationBadge, latestVerification, verificationDetailRows, verificationOutcomeLabelKey, isFailureOutcome } from '$lib/backupVerify';
	import {
		RESTORE_POLL_MS,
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
	import { Button } from '$lib/components/ui/button';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { Badge } from '$lib/components/ui/badge';
	import * as Dialog from '$lib/components/ui/dialog';
	import PathPicker from '$lib/components/PathPicker.svelte';
	import { CORE_RECOVERY_SOURCES, RECOVERY_BACKUP_CHANGED_EVENT, SECURE_BOOT_RECOVERY_SOURCE } from '$lib/recoveryBackup';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { FolderOpen, RotateCcw } from '@lucide/svelte';

	const client = getClient();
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
	let runLogRequest = 0;
	let backupStateRequest = 0;
	let pageActive = true;
	/** Loaded once on mount from backup.secrets_status — drives the
	 * small status pill near the page header. `null` means the
	 * status hasn't been fetched yet (briefly during initial load) or
	 * the call failed entirely. */
	let secretsStatus: SecretsStatus | null = $state(null);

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
	let restorePoll: ReturnType<typeof setTimeout> | null = null;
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

	function stopRestorePoll() {
		if (restorePoll) {
			clearTimeout(restorePoll);
			restorePoll = null;
		}
	}

	function openBrowse(profileId: string, snapshotId: string) {
		browseProfileId = profileId;
		browseSnapshotId = snapshotId;
		browseListing = null;
		browseError = null;
		browseSelected = [];
		browseDestination = '';
		browseOverwrite = false;
		restoreJob = null;
		restoreReport = null;
		restoreError = null;
		stopRestorePoll();
		void browsePath('');
	}

	function closeBrowse() {
		browseRequest++;
		browseProfileId = null;
		browseSnapshotId = null;
		browseListing = null;
		browseError = null;
		browseSelected = [];
		stopRestorePoll();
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

	/** Poll `backup.restore.status` while the job is moving; stops on its own. */
	function scheduleRestorePoll() {
		stopRestorePoll();
		if (!restoreJob || !isRestoreActive(restoreJob)) return;
		restorePoll = setTimeout(async () => {
			const job = restoreJob;
			if (!job) return;
			try {
				const status = await client.call<BackupRestoreStatus>('backup.restore.status', {
					job_id: job.id
				});
				// A newer restore may have been started while this poll was in flight.
				if (restoreJob?.id !== job.id) return;
				restoreJob = status.job;
				if (status.report) restoreReport = status.report;
				if (status.job.state === 'failed') {
					restoreError = status.job.error ?? i18n.t('backups.restoreFailed');
				}
			} catch {
				// The job entry was GC'd or the engine disconnected; stop polling
				// rather than hammering a dead endpoint.
				return;
			}
			scheduleRestorePoll();
		}, RESTORE_POLL_MS);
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
		restoreJob = job;
		scheduleRestorePoll();
	}

	// Page-scoped handle for the post-runBackup status poll so onDestroy can
	// cancel it on SPA navigation — otherwise the 3-second interval keeps
	// running until the backup finishes server-side, which can be minutes.
	let runBackupPoll: ReturnType<typeof setInterval> | null = null;
	let backupStatePoll: ReturnType<typeof setInterval> | null = null;
	function stopRunBackupPoll() {
		if (runBackupPoll !== null) { clearInterval(runBackupPoll); runBackupPoll = null; }
	}

	/** Active backup jobs by profile id — populated by every call to
	 * startBackupJob, used to render a "Init in progress…", "Backing
	 * up…", "Checking…" badge inline with each profile. Cleared when
	 * the job terminates. */
	let activeJobs: Record<string, BackupJob> = $state({});
	let jobPollers: Record<string, ReturnType<typeof setInterval>> = {};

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

	function stopJobPoll(profileId: string) {
		const t = jobPollers[profileId];
		if (t !== undefined) {
			clearInterval(t);
			delete jobPollers[profileId];
		}
	}

	function stopAllJobPolls() {
		for (const id of Object.keys(jobPollers)) stopJobPoll(id);
	}

	async function refreshBackupState() {
		const request = ++backupStateRequest;
		try {
			const [nextProfiles, nextStatus, jobs, schedules] = await Promise.all([
				client.call<BackupProfile[]>('backup.profile.list'),
				client.call<BackupStatus>('backup.status'),
				client.call<BackupJob[]>('backup.jobs.list'),
				client.call<BackupScheduleEntry[]>('backup.schedule.list'),
			]);
			if (!pageActive || request !== backupStateRequest) return;
			profiles = nextProfiles;
			backupStatus = nextStatus;
			scheduleEntries = Object.fromEntries(schedules.map(entry => [entry.profile_id, entry]));
			for (const job of jobs) {
				if ((job.state === 'pending' || job.state === 'running') && !activeJobs[job.profile_id]) {
					rehydrateJobPolling(job);
				}
			}
		} catch { /* Keep the last known state during a transient disconnect. */ }
	}

	/** Attach a 2 s poll for an already-started job, updating the inline
	 * activeJobs badge until it terminates. Shared by startBackupJob,
	 * rehydrateJobPolling (jobs discovered server-side on mount), and
	 * startRestore — previously each of these carried its own copy of
	 * this loop. */
	function attachJobPoll(
		profileId: string,
		job: BackupJob,
		onSuccess?: () => Promise<void> | void,
	) {
		activeJobs[profileId] = job;
		stopJobPoll(profileId);
		jobPollers[profileId] = setInterval(async () => {
			try {
				const updated = await client.call<BackupJob>('backup.jobs.get', { id: job.id });
				activeJobs[profileId] = updated;
				if (updated.state === 'succeeded' || updated.state === 'failed') {
					stopJobPoll(profileId);
					if (updated.state === 'failed') {
						await withToast(
							() => Promise.reject({ message: updated.error ?? i18n.t('backups.jobFailed') }),
							'',
						);
					}
					delete activeJobs[profileId];
					if (onSuccess) await onSuccess();
				}
			} catch {
				// Job entry was GC'd or engine disconnected — stop
				// polling rather than hammering a dead endpoint.
				stopJobPoll(profileId);
				delete activeJobs[profileId];
			}
		}, 2000);
	}

	/** Common path for backup.repo.init / backup.run / backup.repo.check:
	 * fire the RPC, then hand the returned BackupJob to attachJobPoll. On
	 * success calls onSuccess (typically a list refresh) so the operator
	 * sees the new repo_initialized / last_run state immediately. */
	async function startBackupJob(
		profileId: string,
		method: 'backup.repo.init' | 'backup.run' | 'backup.repo.check',
		startMessage: string,
		onSuccess?: () => Promise<void> | void,
	) {
		const job = await withToast(
			() => client.call<BackupJob>(method, { id: profileId }),
			startMessage,
		);
		if (!job) return;
		attachJobPoll(profileId, job, onSuccess);
	}

	/** Fire backup.restore and poll it to completion, reusing the same
	 * activeJobs badge + progress bar as the other backup jobs. */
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
		attachJobPoll(profileId, job, refresh);
	}

	onMount(async () => {
		await Promise.all([refresh(), loadRecoveryContext()]);
		if (!pageActive) return;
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
		if (!pageActive) return;

		// Re-attach pollers for any backup jobs the engine is still
		// running. Without this, reloading the Backups page mid-init
		// or mid-backup loses the in-page activeJobs state and the
		// progress badge disappears — the operator sees stale-looking
		// "Not initialized" / button-enabled state until the job
		// finishes and refresh() pulls the new repo_initialized /
		// last_run from the engine.
		try {
			const activeOnEngine = await client.call<BackupJob[]>('backup.jobs.list');
			if (!pageActive) return;
			for (const job of activeOnEngine) {
				if (job.state === 'pending' || job.state === 'running') {
					rehydrateJobPolling(job);
				}
			}
		} catch { /* engine didn't expose jobs.list; ignore */ }
		if (!pageActive) return;
		backupStatePoll = setInterval(refreshBackupState, 15_000);

		// Auto-open create form with config preset from ?create=config
		if (page.url.searchParams.get('create') === 'config' && isAdmin) {
			showCreate = true;
			newName = 'ATNAS System Recovery';
			newSources = recoverySources.map(source => source.path).join(', ');
			newSchedule = '0 3 * * *';
			selectedSources = new Set(recoverySources.map(source => source.path));
		}
	});

	/** Re-attach a polling timer for a job we discovered server-side
	 * on page mount (rather than created via startBackupJob in this
	 * session). Delegates to attachJobPoll — same terminal-state
	 * handling, same cleanup — always refreshing the profile list on
	 * completion since we don't know the caller's context here. */
	function rehydrateJobPolling(job: BackupJob) {
		attachJobPoll(job.profile_id, job, refresh);
	}

	onDestroy(() => {
		pageActive = false;
		backupStateRequest++;
		runLogRequest++;
		stopRunBackupPoll();
		stopAllJobPolls();
		stopRestorePoll();
		if (backupStatePoll) clearInterval(backupStatePoll);
		if (runLogPoll) clearTimeout(runLogPoll);
	});

	let snapshotCounts: Record<string, number> = $state({});

	async function refresh() {
		const request = ++backupStateRequest;
		try {
			const [nextProfiles, nextStatus, schedules] = await Promise.all([
				client.call<BackupProfile[]>('backup.profile.list'),
				client.call<BackupStatus>('backup.status'),
				client.call<BackupScheduleEntry[]>('backup.schedule.list'),
			]);
			if (!pageActive || request !== backupStateRequest) return;
			profiles = nextProfiles;
			backupStatus = nextStatus;
			scheduleEntries = Object.fromEntries(schedules.map(entry => [entry.profile_id, entry]));
			window.dispatchEvent(new Event(RECOVERY_BACKUP_CHANGED_EVENT));
			// Fetch snapshot counts for initialized repos
			for (const p of profiles.filter(p => p.repo_initialized)) {
				client.call<BackupSnapshot[]>('backup.snapshots', { id: p.id })
					.then(snaps => {
						if (pageActive && request === backupStateRequest) snapshotCounts[p.id] = snaps.length;
					})
					.catch(() => {});
			}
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
		await startBackupJob(id, 'backup.repo.init', i18n.t('backups.initStarted'), refresh);
	}

	async function runBackup(id: string) {
		await startBackupJob(id, 'backup.run', i18n.t('backups.backupStarted'), refresh);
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
		activeJobs[profileId] = job;
		stopJobPoll(profileId);
		jobPollers[profileId] = setInterval(async () => {
			try {
				const status = await client.call<BackupVerifyStatus>('backup.verify.status', { job_id: job.id });
				activeJobs[profileId] = status.job;
				if (status.report) verifyReports[profileId] = status.report;
				if (status.job.state === 'succeeded' || status.job.state === 'failed') {
					stopJobPoll(profileId);
					delete activeJobs[profileId];
					if (status.job.state === 'failed') {
						await withToast(
							() => Promise.reject({ message: status.job.error ?? i18n.t('backups.verifyFailed') }),
							'',
						);
					}
					await refresh();
				}
			} catch {
				// The job entry was GC'd or the engine disconnected; stop
				// polling rather than hammering a dead endpoint.
				stopJobPoll(profileId);
				delete activeJobs[profileId];
			}
		}, 1000);
	}

	async function loadSnapshots(id: string) {
		viewSnapshotsId = id;
		snapshotsLoading = true;
		try {
			snapshots = await client.call<BackupSnapshot[]>('backup.snapshots', { id });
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

	function backupFailureSummary(message: string): string {
		const lines = message.split('\n');
		for (const marker of ['Caused by:', 'Message:']) {
			for (let index = lines.length - 1; index >= 0; index--) {
				if (lines[index].trim() !== marker) continue;
				const detail = lines.slice(index + 1).find(line => line.trim());
				if (detail) return detail.trim();
			}
		}
		return lines.find(line => line.trim())?.trim() ?? message;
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
				const active = activeJobs[current.id];
				const stillRunning = active?.kind === 'run_backup'
					&& (active.state === 'pending' || active.state === 'running');
				if (viewRunLogProfile?.id === current.id && (wasRunning || stillRunning)) {
					runLogPoll = setTimeout(loadRunLogs, 3_000);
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
		'/var/lib/nasty': 'backups.recoverySource.atnasSettings',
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
	<div>
		<p class="text-sm text-muted-foreground mt-0.5">{i18n.t('backups.subtitle')}</p>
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
	</div>


	{#if backupStatus?.running}
		<div class="flex items-center gap-2 rounded-md border border-blue-500/30 bg-blue-500/10 px-4 py-2 text-sm text-blue-400">
			<div class="h-3 w-3 animate-spin rounded-full border-2 border-blue-400 border-t-transparent"></div>
			{i18n.t('backups.inProgress')}
		</div>
	{/if}

	{#if showCreate}
		<Card>
			<CardContent class="pt-6 space-y-4">
				<h3 class="text-lg font-semibold">{i18n.t('backups.newProfile')}</h3>

				<div>
					<Label for="bk-name">{i18n.t('backups.name')} {#if !newName && createTried}<span class="text-xs font-normal text-amber-500">{i18n.t('backups.required')}</span>{/if}</Label>
					<Input id="bk-name" bind:value={newName} placeholder={i18n.t('backups.namePlaceholder')} class="mt-1 max-w-sm {requiredFieldCls(!newName, createTried)}" />
				</div>

				<div>
					<Label>{i18n.t('backups.sources')} {#if !newSources && createTried}<span class="text-xs font-normal text-amber-500">{i18n.t('backups.required')}</span>{/if}</Label>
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
						<div class="mt-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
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
						<div><Label for="bk-s3-ep">{i18n.t('backups.endpoint')}</Label><Input id="bk-s3-ep" bind:value={newS3Endpoint} placeholder="s3.amazonaws.com" class="mt-1 font-mono" /></div>
						<div><Label for="bk-s3-rg">{i18n.t('backups.region')}</Label><Input id="bk-s3-rg" bind:value={newS3Region} placeholder="us-east-1" class="mt-1 font-mono" /></div>
						<div><Label for="bk-s3-bk">{i18n.t('backups.bucket')}</Label><Input id="bk-s3-bk" bind:value={newS3Bucket} placeholder="my-backups" class="mt-1 font-mono" /></div>
						<div><Label for="bk-s3-key">{i18n.t('backups.accessKey')}</Label><Input id="bk-s3-key" bind:value={newS3Key} class="mt-1 font-mono" /></div>
						<div><Label for="bk-s3-sec">{i18n.t('backups.secretKey')}</Label><Input id="bk-s3-sec" type="password" bind:value={newS3Secret} class="mt-1 font-mono" /></div>
					</div>
				{:else if newTargetType === 'sftp'}
					<div class="grid grid-cols-4 gap-3">
						<div><Label for="bk-sftp-h">{i18n.t('backups.host')}</Label><Input id="bk-sftp-h" bind:value={newSftpHost} placeholder="backup.example.com" class="mt-1 font-mono" /></div>
						<div><Label for="bk-sftp-port">{i18n.t('backups.port')}</Label><Input id="bk-sftp-port" type="number" bind:value={newSftpPort} placeholder="22" class="mt-1 font-mono" /></div>
						<div><Label for="bk-sftp-u">{i18n.t('backups.user')}</Label><Input id="bk-sftp-u" bind:value={newSftpUser} placeholder="backup" class="mt-1 font-mono" /></div>
						<div><Label for="bk-sftp-p">{i18n.t('backups.path')}</Label><Input id="bk-sftp-p" bind:value={newSftpPath} placeholder="/backups/nasty" class="mt-1 font-mono" /></div>
					</div>
				{:else if newTargetType === 'rest'}
					<div>
						<Label for="bk-rest">{i18n.t('backups.restUrl')}</Label>
						<Input id="bk-rest" bind:value={newRestUrl} placeholder="https://rest-server:8000/nasty" class="mt-1 font-mono" />
						<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.restUrlHelp')}</p>
					</div>
					<div class="grid grid-cols-2 gap-3">
						<div><Label for="bk-rest-user">{i18n.t('backups.username')}</Label><Input id="bk-rest-user" bind:value={newRestUser} placeholder="nasty-backup" class="mt-1 font-mono" /></div>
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
					<Label for="bk-pass">{i18n.t('backups.encryptionPassword')} {#if !newPassword && createTried}<span class="text-xs font-normal text-amber-500">{i18n.t('backups.required')}</span>{/if}</Label>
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

	{#if loading}
		<p class="text-muted-foreground">{i18n.t('backups.loading')}</p>
	{:else if profiles.length === 0 && !showCreate}
		<!-- First-run empty state: what a backup profile is, why it matters, and
		     the primary action. The toolbar button above stays for repeat use. -->
		<Card>
			<CardContent class="py-8">
				<div class="mx-auto max-w-2xl text-center">
					<h2 class="text-base font-semibold">{i18n.t('onboarding.empty.backups.title')}</h2>
					<p class="mt-2 text-sm text-muted-foreground">{i18n.t('onboarding.empty.backups.body')}</p>
					<p class="mt-2 text-sm text-muted-foreground">{i18n.t('onboarding.empty.backups.hint')}</p>
					{#if canOperateBackups}
						<Button class="mt-4" onclick={() => { showCreate = true; loadSourceData(); }}>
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
											<span class="text-[0.6rem] text-destructive">{i18n.t('backups.invalidSchedule')}</span>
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
									<div class="mt-1 text-xs {profile.last_run.success ? 'text-green-400' : 'text-red-400'}">
										{i18n.t('backups.lastRun', {
											status: i18n.t(profile.last_run.success ? 'backups.statusSuccess' : 'backups.statusFailed'),
											time: formatRunTimestamp(profile.last_run.timestamp),
											secs: profile.last_run.duration_secs,
										})}
									</div>
									{#if !profile.last_run.success}
										<div class="mt-1 max-w-3xl break-words text-xs text-red-300">{backupFailureSummary(profile.last_run.message)}</div>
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
												<span class="font-semibold text-destructive">{i18n.t('backups.verifyFailureBanner')}</span>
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
										<div><Label for="ed-s3-ep">{i18n.t('backups.endpoint')}</Label><Input id="ed-s3-ep" bind:value={editS3Endpoint} placeholder="s3.amazonaws.com" class="mt-1 font-mono" /></div>
										<div><Label for="ed-s3-rg">{i18n.t('backups.region')}</Label><Input id="ed-s3-rg" bind:value={editS3Region} placeholder="us-east-1" class="mt-1 font-mono" /></div>
										<div><Label for="ed-s3-bk">{i18n.t('backups.bucket')}</Label><Input id="ed-s3-bk" bind:value={editS3Bucket} placeholder="my-backups" class="mt-1 font-mono" /></div>
										<div><Label for="ed-s3-key">{i18n.t('backups.accessKey')}</Label><Input id="ed-s3-key" bind:value={editS3Key} class="mt-1 font-mono" /></div>
										<div class="col-span-2">
											<Label for="ed-s3-sec">{i18n.t('backups.secretKey')}</Label>
											<Input id="ed-s3-sec" type="password" bind:value={editS3Secret} placeholder={i18n.t('backups.keepExisting')} class="mt-1 font-mono" />
										</div>
									</div>
								{:else if editTargetType === 'sftp'}
									<div class="grid grid-cols-4 gap-3">
										<div><Label for="ed-sftp-h">{i18n.t('backups.host')}</Label><Input id="ed-sftp-h" bind:value={editSftpHost} placeholder="backup.example.com" class="mt-1 font-mono" /></div>
										<div><Label for="ed-sftp-port">{i18n.t('backups.port')}</Label><Input id="ed-sftp-port" type="number" bind:value={editSftpPort} placeholder="22" class="mt-1 font-mono" /></div>
										<div><Label for="ed-sftp-u">{i18n.t('backups.user')}</Label><Input id="ed-sftp-u" bind:value={editSftpUser} placeholder="backup" class="mt-1 font-mono" /></div>
										<div><Label for="ed-sftp-p">{i18n.t('backups.path')}</Label><Input id="ed-sftp-p" bind:value={editSftpPath} placeholder="/backups/nasty" class="mt-1 font-mono" /></div>
									</div>
								{:else if editTargetType === 'rest'}
									<div>
										<Label for="ed-rest">{i18n.t('backups.restUrl')}</Label>
										<Input id="ed-rest" bind:value={editRestUrl} placeholder="https://rest-server:8000/nasty" class="mt-1 font-mono" />
									</div>
									<div class="grid grid-cols-2 gap-3">
										<div><Label for="ed-rest-user">{i18n.t('backups.username')}</Label><Input id="ed-rest-user" bind:value={editRestUser} placeholder="nasty-backup" class="mt-1 font-mono" /></div>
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
			<Input id="restore-subpath" bind:value={restoreSubpath} placeholder="restored/2026-07-09" class="mt-1 font-mono" />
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
							<div class="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm font-semibold text-destructive">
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
										<div class="flex flex-wrap items-baseline gap-x-2 rounded px-2 py-1 text-xs {isFailureOutcome(row.outcome) ? 'bg-destructive/10 text-destructive' : 'text-muted-foreground'}">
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
					{#if index > 0}<span class="text-muted-foreground/60">/</span>{/if}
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
				<p class="break-words text-sm text-destructive" role="alert">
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
						<p class="mt-1 text-xs text-destructive" role="alert">{browseDestinationProblemView}</p>
					{/if}
					{#if browseCollision}
						<p class="mt-1 text-xs text-destructive" role="alert">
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

			{#if restoreJob}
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
						<p class="break-words text-sm text-destructive" role="status">{restoreError}</p>
					{/if}
				</div>
			{/if}

			{#if restoreReport}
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
