/**
 * The backup centre's pure model — everything the desktop view has to decide
 * that is not markup or an RPC.
 *
 * The view (`lib/components/backups/BackupsView.svelte`) is mounted two ways:
 * as `/backups` through the thin route adapter, and inside a desktop window.
 * Both mounts must agree about:
 *
 *   - which engine jobs are still moving, and which progress number is real
 *     (a backup run has no fraction; pretending `0%` is worse than saying
 *     "working");
 *   - what a failed run means (the verbatim engine message is the evidence; the
 *     hint below it is only a suggestion) and which action may retry it;
 *   - what belongs on the run-history and restore-point timelines, and how the
 *     two records the engine can return for the same run (the persisted
 *     `last_run` and the still-retained job entry) collapse into one row;
 *   - whether polling is allowed at all (DESKTOP.md R2 C8: `active &&
 *     !document.hidden`).
 *
 * Keeping those rules here is what lets vitest prove them in a Node
 * environment with no DOM. Nothing in this file reads Svelte state, the client,
 * `document` or `window`, and every user-visible string is a catalog key — never
 * English copy.
 *
 * ## The rule this file protects
 *
 * A window close/minimise is a UI event. The engine's job registry
 * (`JobRegistry` in `engine/nasty-backup/src/jobs.rs`) owns the job: the work is
 * a tokio task, the registry lives on the long-lived `BackupService`, and no
 * RPC in the engine cancels a backup job. So the only thing a close can stop is
 * polling — and even that is expressed here as `shouldPollJobs`, never as a
 * write to the engine.
 */

import { normalizePercent, parseTimestamp } from './task-center';
import type {
	BackupJob,
	BackupJobKind,
	BackupJobState,
	BackupProfile,
	BackupSnapshot,
	VerificationState
} from './types';

/** The engine job's kind → the catalog key naming it in the UI. */
const KIND_LABEL_KEYS: Record<BackupJobKind, string> = {
	init_repo: 'backups.jobKind.init_repo',
	run_backup: 'backups.jobKind.run_backup',
	check_repo: 'backups.jobKind.check_repo',
	restore: 'backups.jobKind.restore',
	restore_files: 'backups.jobKind.restore_files',
	verify: 'backups.jobKind.verify'
};

/**
 * Catalog key for a job kind. `null` for a kind this build does not know — an
 * engine newer than the UI. The caller then shows the wire value verbatim
 * rather than inventing a label.
 */
export function jobKindLabelKey(kind: BackupJobKind | string): string | null {
	return KIND_LABEL_KEYS[kind as BackupJobKind] ?? null;
}

/** Catalog key for a job state. Exhaustive over the wire enum. */
export function jobStateLabelKey(state: BackupJobState): string {
	return `backups.jobState.${state}`;
}

/** Pending and running are the only non-terminal states. */
export function isActiveJob(job: Pick<BackupJob, 'state'>): boolean {
	return job.state === 'pending' || job.state === 'running';
}

/**
 * Progress percentage the engine actually reported, or `null`.
 *
 * `progress_fraction` is populated only by restore/verify jobs (`jobs.rs`). A
 * backup run reports no fraction, so the view shows an indeterminate state
 * instead of a bar sitting at 0% — "0%" reads as "stuck", which is a lie.
 */
export function jobPercent(job: Pick<BackupJob, 'progress_fraction'>): number | null {
	if (job.progress_fraction == null) return null;
	return normalizePercent(job.progress_fraction * 100);
}

/** Which action may retry a failed job of this kind; `null` means "not from here". */
export type RetryKind = 'run' | 'init' | 'check' | 'verify';

export function jobRetryKind(kind: BackupJobKind | string): RetryKind | null {
	switch (kind) {
		case 'init_repo':
			return 'init';
		case 'run_backup':
			return 'run';
		case 'check_repo':
			return 'check';
		case 'verify':
			return 'verify';
		// A failed restore is retried from the restore panel, which still holds
		// the exact profile/snapshot/paths/destination it was started with.
		default:
			return null;
	}
}

/**
 * Jobs in display order: active work first (oldest started first, so the one
 * that has been running longest does not get pushed down by a new one), then
 * finished work newest first. The registry keeps finished entries for an hour,
 * which is exactly the "recent outcomes" strip.
 */
export function sortJobs(jobs: readonly BackupJob[]): BackupJob[] {
	const startedAt = (job: BackupJob): number =>
		parseTimestamp(job.started_at) ?? parseTimestamp(job.created_at) ?? Number.MAX_SAFE_INTEGER;
	const finishedAt = (job: BackupJob): number =>
		parseTimestamp(job.finished_at) ?? parseTimestamp(job.created_at) ?? Number.MIN_SAFE_INTEGER;
	return [...jobs].sort((left, right) => {
		const leftActive = isActiveJob(left);
		const rightActive = isActiveJob(right);
		if (leftActive !== rightActive) return leftActive ? -1 : 1;
		if (leftActive) {
			const byStart = startedAt(left) - startedAt(right);
			if (byStart !== 0) return byStart;
		} else {
			const byFinish = finishedAt(right) - finishedAt(left);
			if (byFinish !== 0) return byFinish;
		}
		return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
	});
}

/**
 * The restore job the floating panel should adopt after a remount, if any.
 *
 * A window close destroys the view's `restoreJob` variable but not the engine's
 * job. On reopen the registry still has it; adopting the oldest active restore
 * is what makes the progress window reappear over a job the operator started in
 * the closed window.
 */
export function activeRestoreJob(jobs: readonly BackupJob[]): BackupJob | null {
	const restores = jobs.filter(
		(job) => (job.kind === 'restore' || job.kind === 'restore_files') && isActiveJob(job)
	);
	return sortJobs(restores)[0] ?? null;
}

// ── failure diagnosis ─────────────────────────────────────────────────────

/**
 * The engine's own failure text, the line that actually names the cause, and a
 * catalog key for a hint. `raw` is NEVER rewritten: it is the evidence an
 * operator pastes into a bug report or compares against the journal.
 */
export interface FailureDiagnosis {
	/** Verbatim engine message, line breaks and all. */
	raw: string;
	/** The most specific line (last `Caused by:` / `Message:` detail, else the first line). */
	summary: string;
	/** Catalog key for the suggestion below the raw text. */
	hintKey: string;
}

/**
 * The most useful line of an engine error.
 *
 * Rustic wraps its errors as `…\n\nCaused by:\n    <detail>`, often more than
 * once. The last marker's detail is the most specific. Exported so the history
 * rows can show the same sentence the profile card diagnoses.
 */
export function backupFailureSummary(message: string): string {
	const lines = message.split('\n');
	for (const marker of ['Caused by:', 'Message:']) {
		for (let index = lines.length - 1; index >= 0; index--) {
			if (lines[index].trim() !== marker) continue;
			const detail = lines.slice(index + 1).find((line) => line.trim());
			if (detail) return detail.trim();
		}
	}
	return lines.find((line) => line.trim())?.trim() ?? message;
}

const HINTS: ReadonlyArray<readonly [RegExp, string]> = [
	[/no space left|errno 28|disk quota/i, 'backups.diagnosis.noSpace'],
	[/permission denied|errno 13|access denied|operation not permitted/i, 'backups.diagnosis.permission'],
	[
		/connection refused|connection reset|timed out|timeout|network is unreachable|dns|resolve host|certificate|handshake|tls/i,
		'backups.diagnosis.network'
	],
	[
		/password|decrypt|passphrase|authentication|unauthorized|access key/i,
		'backups.diagnosis.credentials'
	],
	[/repository|repo\b|not initialized|rustic|no such file|missing/i, 'backups.diagnosis.repository']
];

/**
 * Diagnose a failed run/job from its verbatim message.
 *
 * The hint order is deliberate: a disk-full error also mentions the repository,
 * so the concrete cause wins. An empty message still yields a diagnosis
 * (`raw: ''`, generic hint) rather than nothing — "failed with no message" is
 * itself information.
 */
export function diagnoseFailure(message: string | null | undefined): FailureDiagnosis {
	const raw = message ?? '';
	for (const [pattern, hintKey] of HINTS) {
		if (pattern.test(raw)) return { raw, summary: backupFailureSummary(raw), hintKey };
	}
	return { raw, summary: backupFailureSummary(raw), hintKey: 'backups.diagnosis.generic' };
}

// ── run history ────────────────────────────────────────────────────────────

export type HistoryStatus = 'ok' | 'failed' | 'running' | 'unknown';

/** One row of the run-history timeline, normalised from either engine record. */
export interface HistoryEntry {
	/** Stable across polls: one row per (source, profile, instant, kind). */
	id: string;
	kind: BackupJobKind;
	profileId: string;
	profileName: string;
	/** Unix seconds; `0` when the engine timestamp was unparseable. */
	at: number;
	status: HistoryStatus;
	/** Engine-supplied message (verbatim, may be empty). Server data, not UI copy. */
	message: string;
	snapshotId: string | null;
	durationSecs: number | null;
	/** The action that may retry this entry; `null` when there is nothing to retry. */
	retry: RetryKind | null;
}

/** A verification verdict's timeline status. `unverifiable` is not a success. */
function verificationStatus(state: VerificationState): HistoryStatus {
	switch (state) {
		case 'verified':
		case 'sampled_verified':
			return 'ok';
		case 'failed':
			return 'failed';
		case 'unverifiable':
			return 'unknown';
	}
}

function jobStatus(job: BackupJob): HistoryStatus {
	switch (job.state) {
		case 'succeeded':
			return 'ok';
		case 'failed':
			return 'failed';
		case 'pending':
		case 'running':
			return 'running';
	}
}

/**
 * The run-history timeline.
 *
 * Two sources overlap on purpose:
 *
 *   - `profile.last_run` is the PERSISTED record: it survives an engine restart
 *     and is the only history that exists after the job registry's one-hour
 *     retention;
 *   - `backup.jobs.list` carries every kind (`init_repo`, `check_repo`,
 *     `verify`, `restore`) plus the still-active jobs, which `last_run` does
 *     not represent at all.
 *
 * A completed backup appears in both, with timestamps a second or two apart.
 * The dedupe key is profile + instant of the run, so the timeline shows one row
 * instead of two near-identical ones; if the timestamps differ by more than a
 * second (a clock step, a different run) both rows survive rather than being
 * silently merged.
 */
export function historyTimeline(
	profiles: readonly BackupProfile[],
	jobs: readonly BackupJob[]
): HistoryEntry[] {
	const entries: HistoryEntry[] = [];
	const names = new Map(profiles.map((profile) => [profile.id, profile.name]));
	// A persisted run and the still-retained job for the SAME run are normally a
	// second or two apart (the run's timestamp is taken at completion; the job
	// stamps `finished_at` right after). Five seconds is wide enough to absorb
	// that and narrow enough that two genuinely different runs — which the
	// engine cannot even start within the same second for one profile — stay
	// separate rows. A matching snapshot id wins regardless of the clock.
	const persistedRuns = new Map<string, { at: number; snapshotId: string | null }>();
	const persistedVerifications = new Map<string, number>();

	for (const profile of profiles) {
		const run = profile.last_run;
		if (!run) continue;
		const at = parseTimestamp(run.timestamp) ?? 0;
		persistedRuns.set(profile.id, { at, snapshotId: run.snapshot_id ?? null });
		entries.push({
			id: `last:${profile.id}:${at}`,
			kind: 'run_backup',
			profileId: profile.id,
			profileName: profile.name,
			at,
			status: run.success ? 'ok' : 'failed',
			message: run.message,
			snapshotId: run.snapshot_id ?? null,
			durationSecs: run.duration_secs,
			retry: run.success ? null : 'run'
		});
		const verification = run.verification;
		if (!verification) continue;
		const verifiedAt = parseTimestamp(verification.verified_at) ?? at;
		persistedVerifications.set(profile.id, verifiedAt);
		entries.push({
			id: `verify:${profile.id}:${verifiedAt}`,
			kind: 'verify',
			profileId: profile.id,
			profileName: profile.name,
			at: verifiedAt,
			status: verificationStatus(verification.state),
			message: verification.summary,
			snapshotId: verification.snapshot_id ?? null,
			durationSecs: null,
			retry:
				verification.state === 'failed' || verification.state === 'unverifiable'
					? 'verify'
					: null
		});
	}

	const sameRun = (profileId: string, at: number, snapshotId: string | null): boolean => {
		const persisted = persistedRuns.get(profileId);
		if (!persisted) return false;
		if (snapshotId && persisted.snapshotId && snapshotId === persisted.snapshotId) return true;
		return Math.abs(persisted.at - at) <= 5;
	};

	for (const job of jobs) {
		const finished = parseTimestamp(job.finished_at);
		const at = finished ?? parseTimestamp(job.started_at) ?? parseTimestamp(job.created_at) ?? 0;
		const snapshotId = jobSnapshotId(job);
		if (job.kind === 'run_backup' && finished !== null && sameRun(job.profile_id, at, snapshotId)) {
			continue;
		}
		if (job.kind === 'verify' && finished !== null) {
			const persisted = persistedVerifications.get(job.profile_id);
			if (persisted !== undefined && Math.abs(persisted - at) <= 5) continue;
		}
		const status = jobStatus(job);
		const started = parseTimestamp(job.started_at);
		entries.push({
			id: `job:${job.id}`,
			kind: job.kind,
			profileId: job.profile_id,
			profileName: names.get(job.profile_id) ?? job.profile_id,
			at,
			status,
			message: job.error ?? job.progress ?? '',
			snapshotId,
			durationSecs:
				finished != null && started != null ? Math.max(0, finished - started) : null,
			retry: status === 'failed' ? jobRetryKind(job.kind) : null
		});
	}

	return entries.sort((left, right) => {
		if (left.at !== right.at) return right.at - left.at;
		return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
	});
}

/** Snapshot a finished job wrote/read, when its result payload carries one. */
function jobSnapshotId(job: Pick<BackupJob, 'result'>): string | null {
	const result = job.result as { snapshot_id?: unknown } | null | undefined;
	return typeof result?.snapshot_id === 'string' ? result.snapshot_id : null;
}

// ── restore points ─────────────────────────────────────────────────────────

/** One snapshot offered as a restore point, already joined to its profile. */
export interface RestorePoint {
	/** Stable key: profile + snapshot id. */
	id: string;
	profileId: string;
	profileName: string;
	snapshotId: string;
	/** Engine timestamp, unchanged (the view formats it). */
	time: string;
	/** Unix seconds; `0` when unparseable. */
	at: number;
	hostname: string;
	paths: string[];
	/** The raw snapshot, so "Restore snapshot" reuses the existing dialog. */
	snapshot: BackupSnapshot;
}

/**
 * Snapshots of every initialised profile as one newest-first timeline.
 *
 * Profiles are passed in their list order and snapshots in the engine's, and
 * the sort is stable by (time desc, id), so two polls of unchanged data cannot
 * reorder the list under the operator's cursor.
 */
export function restorePoints(
	profiles: readonly BackupProfile[],
	snapshotsByProfile: Readonly<Record<string, readonly BackupSnapshot[]>>
): RestorePoint[] {
	const points: RestorePoint[] = [];
	for (const profile of profiles) {
		if (!profile.repo_initialized) continue;
		for (const snapshot of snapshotsByProfile[profile.id] ?? []) {
			points.push({
				id: `${profile.id}:${snapshot.id}`,
				profileId: profile.id,
				profileName: profile.name,
				snapshotId: snapshot.id,
				time: snapshot.time,
				at: parseTimestamp(snapshot.time) ?? 0,
				hostname: snapshot.hostname,
				paths: snapshot.paths,
				snapshot
			});
		}
	}
	return points.sort((left, right) => {
		if (left.at !== right.at) return right.at - left.at;
		return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
	});
}

// ── polling gate (DESKTOP.md R2 C8) ────────────────────────────────────────

/**
 * The exact C8 condition. `active` is the host's "topmost, not minimized";
 * `documentHidden` mirrors `document.visibilityState === 'hidden'`.
 */
export function backupPollingAllowed(active: boolean, documentHidden: boolean): boolean {
	return active && !documentHidden;
}

/**
 * Whether the job poller should be scheduled at all.
 *
 * No active work means no timer: a finished job must not keep a window awake.
 * The caller is responsible for clearing an already-scheduled timer when the
 * gate closes mid-wait.
 */
export function shouldPollJobs(
	active: boolean,
	documentHidden: boolean,
	hasActiveWork: boolean
): boolean {
	return hasActiveWork && backupPollingAllowed(active, documentHidden);
}

// ── restore retry ──────────────────────────────────────────────────────────

/**
 * The request a restore was started with, retained so a failure can be retried
 * with the SAME profile, snapshot, paths, destination and overwrite choice.
 * The engine has no "retry job" RPC; a retry is a new `backup.restore` call.
 */
export interface RestoreRequest {
	profileId: string;
	snapshotId: string;
	/** Empty for a whole-snapshot restore. */
	paths: string[];
	/** Selective destination under `/fs`. */
	destination: string;
	/** Whole-snapshot destination under `/fs`. */
	dest: string;
	overwrite: boolean;
}

/** Request for the multi-select restore (paths relative to the snapshot root). */
export function selectiveRestoreRequest(
	profileId: string,
	snapshotId: string,
	paths: readonly string[],
	destination: string,
	overwrite: boolean
): RestoreRequest {
	return {
		profileId,
		snapshotId,
		paths: [...paths],
		destination: destination.trim().replace(/\/+$/, ''),
		dest: '',
		overwrite
	};
}

/** Request for the whole-snapshot restore dialog. */
export function wholeRestoreRequest(
	profileId: string,
	snapshotId: string,
	dest: string,
	overwrite: boolean
): RestoreRequest {
	return { profileId, snapshotId, paths: [], destination: '', dest, overwrite };
}

/**
 * `backup.restore` params for a retained request. Both wire shapes belong to the
 * same RPC (`router/backup_restore.rs`): `paths` selects the per-item form,
 * otherwise the whole-snapshot form is used. Never invent new parameters.
 */
export function restoreRequestPayload(request: RestoreRequest): Record<string, unknown> {
	if (request.paths.length > 0) {
		return {
			profile_id: request.profileId,
			snapshot: request.snapshotId,
			paths: [...request.paths],
			destination: request.destination,
			overwrite: request.overwrite
		};
	}
	return {
		id: request.profileId,
		snapshot_id: request.snapshotId,
		dest: request.dest,
		allow_overwrite: request.overwrite
	};
}
