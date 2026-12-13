/**
 * Global task centre — one row model over every in-flight and recently finished
 * job the WebUI can already see.
 *
 * ## Why this module exists
 *
 * DSM keeps a notification/task centre in the top bar: everything currently
 * running and everything that recently finished is in one list, and each row
 * takes you to the page that owns it. ATNAS had that information spread over
 * `/operations`, `/backups`, `/downloads` and `/snapshots`, so an operator had
 * to already know where to look. This file builds the single model behind the
 * shell's top-bar panel; `$lib/components/TaskCenter.svelte` is only markup.
 *
 * ## Sources — only what the UI already calls
 *
 * Read from `engine/atnas-engine/src/registry/methods.rs`, and deliberately the
 * same RPCs the owning pages poll, so the panel cannot disagree with the page it
 * links to:
 *
 *   operations ← `system.operations.list`
 *     Covers scrubs, device evacuations/removals, reconcile, copygc, and
 *     in-flight file copies (`kind: "copy"`), plus the last scrub outcome per
 *     filesystem. So this one source is also the "file job list".
 *   backups    ← `backup.jobs.list` (+ `backup.profile.list` for the display
 *     name; the job only carries the profile id). `backup.status` was not used:
 *     `backup.jobs.list` is strictly richer (kind, state, error, timestamps) and
 *     `backup.status` would only add the id that the jobs already carry.
 *   snapshots  ← `snapshot_files.restore.status`, one call per mounted
 *     filesystem (`fs.list` names them). The engine scopes these jobs to the
 *     session that started the restore, so a restore started elsewhere is
 *     invisible here by design — that is the engine's privacy rule, not a bug.
 *   downloads  ← `downloads.list`
 *
 * `alerts.list` does not exist; `system.alerts` returns *active* alert
 * occurrences (not finished work), and the shell's status band already shows
 * them on every page. Duplicating them here would make one alert read as two
 * unrelated items, so the panel does not aggregate alerts.
 *
 * ## What it is not
 *
 * No DOM, no RPC, no i18n import at module scope: every user-visible string is a
 * catalog key resolved by the component (or by `formatTaskAge`, which takes the
 * translator in). That is what makes the normalisation testable in this
 * environment, and it is why a language switch re-renders the panel instead of
 * freezing the labels at import time.
 */

import { actionOf, type DeployJob } from './app-deploy-activity';
import { downloadPercent, type DownloadJob } from './downloads';
import { restorePercent, type SnapshotRestoreJob } from './snapshot-files';
import type { BackupJob, Operation } from './types';

/** One engine source the panel aggregates. */
export type TaskSource =
	| 'operations'
	| 'backups'
	| 'snapshots'
	| 'downloads'
	| 'app-deploy'
	| 'photo-backup';

/**
 * Display order for running rows. Sources whose rows carry the most context
 * (filesystem, device, percentage) come first; a stable order also means adding
 * a download never reorders the row an operator is watching.
 */
export const TASK_SOURCE_ORDER: readonly TaskSource[] = [
	'operations',
	'backups',
	'snapshots',
	'downloads',
	'app-deploy',
	'photo-backup'
];

/** Page that owns each source. This is the row's deep link. */
export const TASK_SOURCE_HREF: Record<TaskSource, string> = {
	operations: '/operations',
	backups: '/backups',
	snapshots: '/snapshots',
	downloads: '/downloads',
	'app-deploy': '/apps',
	'photo-backup': '/photos'
};

/** Catalog key naming each source (used in the "did not answer" note). */
export const TASK_SOURCE_LABEL_KEY: Record<TaskSource, string> = {
	operations: 'taskCenter.source.operations',
	backups: 'taskCenter.source.backups',
	snapshots: 'taskCenter.source.snapshots',
	downloads: 'taskCenter.source.downloads',
	'app-deploy': 'taskCenter.source.appDeploy',
	'photo-backup': 'taskCenter.source.photoBackup'
};

export type TaskPhase = 'running' | 'recent';
export type TaskOutcome = 'ok' | 'failed' | 'cancelled';

/**
 * One source's payload for this round.
 *
 * `error` is per source on purpose: one RPC rejecting must not blank the panel,
 * so the caller gives each call its own slot. `data` survives a failed round so
 * a transient blip shows the last good rows instead of an empty list.
 */
export interface SourceState<T> {
	/** Last known payload, or null when this source has never answered. */
	data?: T[] | null;
	/** Set when the round's call failed. */
	error?: string | null;
}

/** One finished phone-backup run, as `photos.backup.status` reports it. */
export interface PhotoBackupRun {
	status: 'completed' | 'partial' | 'failed' | 'cancelled' | string;
	started_at: number;
	finished_at: number;
	uploaded: number;
	skipped: number;
	duplicates: number;
	failed: number;
	bytes_uploaded: number;
}

/** One backup device, with the newest run when there is one. */
export interface PhotoBackupDevice {
	device_id: string;
	name: string;
	created_at: number;
	last_seen_at: number;
	last_success_at: number | null;
	last_run: PhotoBackupRun | null;
}
export interface TaskCenterSources {
	operations?: SourceState<Operation>;
	backups?: SourceState<BackupJob>;
	snapshots?: SourceState<SnapshotRestoreJob>;
	downloads?: SourceState<DownloadJob>;
	/** jobs.list filtered to kind prefix pps. (deploys the engine recorded). */
	appDeploy?: SourceState<DeployJob>;
	/** photos.backup.status flattened to devices with a run (see the source note). */
	photoBackup?: SourceState<PhotoBackupDevice>;
	/** profile id → display name from `backup.profile.list`. */
	backupProfileNames?: Record<string, string> | null;
}

/** One row of the panel, already normalised. */
export interface TaskRow {
	/** Stable across polls: the same work keeps the same id. */
	id: string;
	source: TaskSource;
	phase: TaskPhase;
	/** Catalog key for the kind of work; null when the engine kind is unknown. */
	labelKey: string | null;
	/** Wire kind, shown verbatim when `labelKey` is null (an engine newer than the UI). */
	engineKind: string;
	filesystem: string | null;
	target: string | null;
	/** Engine-supplied sentence (progress detail or an error). Server data, not UI copy. */
	detail: string | null;
	href: string;
	/** 0-100 when the engine reported it; null means unknown, never "0%". */
	percent: number | null;
	/** Only set for a finished row. */
	outcome: TaskOutcome | null;
	/** Unix seconds: start time while running, finish time when recent. */
	timestamp: number | null;
}

export interface TaskCenterModel {
	/** Every running row, ordered (not truncated — the component folds it). */
	running: TaskRow[];
	/** Every recent row, newest first. */
	recent: TaskRow[];
	/** Badge number: all running work, including rows folded away. */
	runningCount: number;
	/** Recent rows that failed — drives the badge's error styling. */
	failedCount: number;
	hasFailure: boolean;
	/** Sources that answered this round. */
	answered: TaskSource[];
	/** Sources that reported an error this round (with or without stale rows). */
	failed: TaskSource[];
	/** Sources the caller could not even ask (older engine without the RPC). */
	absent: TaskSource[];
	/** True when at least one source was asked and none answered. */
	allFailed: boolean;
}

export interface TaskCenterOptions {
	backupProfileNames?: Record<string, string> | null;
}

/** How many rows each section shows before folding into "and N more". */
export const TASK_CENTER_RUNNING_LIMIT = 4;
export const TASK_CENTER_RECENT_LIMIT = 3;

// ── kind labels ────────────────────────────────────────────────────────────
//
// Operation kinds reuse the Operations page's own keys: one label per engine
// kind for the whole app, so "Scrub" cannot drift into two spellings.

const OPERATION_LABEL_KEYS: Record<string, string> = {
	scrub: 'operations.kindScrub',
	evacuate: 'operations.kindEvacuate',
	remove: 'operations.kindRemove',
	reconcile: 'operations.kindReconcile',
	copygc: 'operations.kindCopygc',
	copy: 'operations.kindCopy'
};

const BACKUP_LABEL_KEYS: Record<string, string> = {
	init_repo: 'taskCenter.kind.backupInit',
	run_backup: 'taskCenter.kind.backupRun',
	check_repo: 'taskCenter.kind.backupCheck',
	restore: 'taskCenter.kind.backupRestore'
};

const DOWNLOAD_LABEL_KEY = 'taskCenter.kind.download';
const RESTORE_LABEL_KEY = 'taskCenter.kind.snapshotRestore';

/**
 * Scrub outcome → the three states the panel reports. Exhaustive over the wire
 * enum, so a new engine outcome breaks the build here rather than silently
 * reading as a failure.
 */
const SCRUB_OUTCOMES: Record<NonNullable<Operation['last_outcome']>, TaskOutcome> = {
	ok: 'ok',
	corrected: 'ok',
	cancelled: 'cancelled',
	errors: 'failed',
	uncorrected: 'failed',
	failed_corrected: 'failed',
	failed_uncorrected: 'failed',
	failed: 'failed'
};

export function outcomeLabelKey(outcome: TaskOutcome): string {
	return `taskCenter.outcome.${outcome}`;
}

/** Badge variant per outcome: `destructive` is reserved for a real failure. */
export function outcomeBadgeVariant(
	outcome: TaskOutcome
): 'secondary' | 'destructive' | 'outline' {
	switch (outcome) {
		case 'ok':
			return 'secondary';
		case 'failed':
			return 'destructive';
		case 'cancelled':
			return 'outline';
	}
}

// ── normalisation helpers ──────────────────────────────────────────────────

/** Clamp to 0-100; anything non-finite or negative is "unknown", not zero. */
export function normalizePercent(value: number | null | undefined): number | null {
	if (value == null || !Number.isFinite(value)) return null;
	return Math.max(0, Math.min(100, Math.round(value)));
}

/** RFC3339 (backup jobs) → unix seconds; unparseable is null, never NaN. */
export function parseTimestamp(value: string | null | undefined): number | null {
	if (!value) return null;
	const parsed = Date.parse(value);
	return Number.isNaN(parsed) ? null : Math.floor(parsed / 1000);
}

function clean(value: string | null | undefined): string | null {
	const trimmed = (value ?? '').trim();
	return trimmed.length > 0 ? trimmed : null;
}

function unixOrNull(value: number | null | undefined): number | null {
	return value != null && Number.isFinite(value) ? value : null;
}

// ── per-source normalisation ───────────────────────────────────────────────

/**
 * `system.operations.list` → rows.
 *
 * Running rows are `state: "running"` (scrub, evacuate, remove, copy) or
 * `state: "active"` (reconcile/copygc actually moving data). `idle` and
 * `paused` rows are the panel's way to *start* work, not work in progress, so
 * they are excluded — except an idle scrub row, which is a finished one: it
 * carries `last_run_at`/`last_outcome` and is exactly the "recent" item.
 */
export function operationRows(operations: readonly Operation[]): TaskRow[] {
	const rows: TaskRow[] = [];
	for (const operation of operations) {
		const running = operation.state === 'running' || operation.state === 'active';
		const labelKey = OPERATION_LABEL_KEYS[operation.kind] ?? null;
		const filesystem = clean(operation.fs);
		// A file copy's `target` is an opaque job id, not a path; the engine's
		// detail sentence ("Copying files to …") already names the destination,
		// so showing the id would be noise next to it.
		const target = operation.kind === 'copy' ? null : clean(operation.target);

		if (running) {
			rows.push({
				id: `operations:${operation.kind}:${filesystem ?? ''}:${operation.target ?? ''}`,
				source: 'operations',
				phase: 'running',
				labelKey,
				engineKind: operation.kind,
				filesystem,
				target,
				detail: clean(operation.detail),
				href: TASK_SOURCE_HREF.operations,
				percent: normalizePercent(operation.progress_percent),
				outcome: null,
				timestamp: null
			});
			continue;
		}
		// Only the scrub line has a recorded past run; reconcile/copygc idle rows
		// are settings, and the idle evacuate row is a placeholder.
		if (operation.kind !== 'scrub' || operation.last_run_at == null) continue;
		rows.push({
			id: `operations:scrub:${filesystem ?? ''}:last`,
			source: 'operations',
			phase: 'recent',
			labelKey,
			engineKind: operation.kind,
			filesystem,
			target: null,
			// The idle row's detail is the engine's own last-run sentence
			// ("Last run found uncorrected errors"), already rendered verbatim by
			// the Operations page.
			detail: clean(operation.detail),
			href: TASK_SOURCE_HREF.operations,
			percent: null,
			outcome: operation.last_outcome ? SCRUB_OUTCOMES[operation.last_outcome] ?? 'failed' : null,
			timestamp: unixOrNull(operation.last_run_at)
		});
	}
	return rows;
}

/** `backup.jobs.list` → rows, naming the profile rather than its UUID. */
export function backupRows(
	jobs: readonly BackupJob[],
	profileNames: Record<string, string> | null | undefined = null
): TaskRow[] {
	const rows: TaskRow[] = [];
	for (const job of jobs) {
		const running = job.state === 'pending' || job.state === 'running';
		const finished = job.state === 'succeeded' || job.state === 'failed';
		if (!running && !finished) continue;
		rows.push({
			id: `backups:${job.id}`,
			source: 'backups',
			phase: running ? 'running' : 'recent',
			labelKey: BACKUP_LABEL_KEYS[job.kind] ?? null,
			engineKind: job.kind,
			// A backup targets a repository, not one filesystem: the profile is
			// the "where" a user can act on.
			filesystem: null,
			target: clean(profileNames?.[job.profile_id]) ?? clean(job.profile_id),
			detail: clean(job.progress) ?? clean(job.error),
			href: TASK_SOURCE_HREF.backups,
			// Coarse 0-1 fraction; only restore jobs report it today.
			percent:
				job.progress_fraction == null ? null : normalizePercent(job.progress_fraction * 100),
			outcome: finished ? (job.state === 'failed' ? 'failed' : 'ok') : null,
			timestamp: running
				? parseTimestamp(job.started_at) ?? parseTimestamp(job.created_at)
				: parseTimestamp(job.finished_at)
		});
	}
	return rows;
}

/** `downloads.list` → rows. */
export function downloadRows(jobs: readonly DownloadJob[]): TaskRow[] {
	const rows: TaskRow[] = [];
	for (const job of jobs) {
		const running = job.state === 'queued' || job.state === 'downloading';
		const finished =
			job.state === 'done' || job.state === 'failed' || job.state === 'cancelled';
		if (!running && !finished) continue;
		rows.push({
			id: `downloads:${job.id}`,
			source: 'downloads',
			phase: running ? 'running' : 'recent',
			labelKey: DOWNLOAD_LABEL_KEY,
			engineKind: 'download',
			filesystem: clean(job.filesystem),
			target: clean(job.path) ?? clean(job.filename),
			// A failure explains itself; a running transfer's URL is already on
			// the page the row links to.
			detail: clean(job.error),
			href: TASK_SOURCE_HREF.downloads,
			percent: downloadPercent(job),
			outcome: finished
				? job.state === 'failed'
					? 'failed'
					: job.state === 'cancelled'
						? 'cancelled'
						: 'ok'
				: null,
			timestamp: running ? unixOrNull(job.started_at) : unixOrNull(job.finished_at)
		});
	}
	return rows;
}

/** `snapshot_files.restore.status` (all filesystems merged) → rows. */
export function restoreRows(jobs: readonly SnapshotRestoreJob[]): TaskRow[] {
	const rows: TaskRow[] = [];
	for (const job of jobs) {
		const running = job.state === 'running';
		const finished =
			job.state === 'succeeded' ||
			job.state === 'failed' ||
			job.state === 'refused' ||
			job.state === 'cancelled';
		if (!running && !finished) continue;
		rows.push({
			id: `snapshots:${job.id}`,
			source: 'snapshots',
			phase: running ? 'running' : 'recent',
			labelKey: RESTORE_LABEL_KEY,
			engineKind: job.kind,
			filesystem: clean(job.filesystem),
			target: clean(job.target),
			detail: clean(job.error),
			href: TASK_SOURCE_HREF.snapshots,
			percent: restorePercent(job),
			outcome: finished
				? job.state === 'failed' || job.state === 'refused'
					? 'failed'
					: job.state === 'cancelled'
						? 'cancelled'
						: 'ok'
				: null,
			timestamp: running ? unixOrNull(job.started_at) : unixOrNull(job.finished_at)
		});
	}
	return rows;
}

// ── ordering and folding ───────────────────────────────────────────────────

function compareIds(left: string, right: string): number {
	return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Running rows: by source (see `TASK_SOURCE_ORDER`), then oldest first, so the
 * job that has been going longest sits at the top and a new row never displaces
 * one already on screen. Rows without a start time (array operations carry
 * none) keep engine order within their source.
 */
export function sortRunning(rows: readonly TaskRow[]): TaskRow[] {
	return [...rows].sort((left, right) => {
		const leftSource = TASK_SOURCE_ORDER.indexOf(left.source);
		const rightSource = TASK_SOURCE_ORDER.indexOf(right.source);
		if (leftSource !== rightSource) return leftSource - rightSource;
		const leftTime = left.timestamp ?? Number.MAX_SAFE_INTEGER;
		const rightTime = right.timestamp ?? Number.MAX_SAFE_INTEGER;
		if (leftTime !== rightTime) return leftTime - rightTime;
		return compareIds(left.id, right.id);
	});
}

/** Recent rows: newest first. A missing finish time sorts last, never first. */
export function sortRecent(rows: readonly TaskRow[]): TaskRow[] {
	return [...rows].sort((left, right) => {
		const leftTime = left.timestamp ?? Number.MIN_SAFE_INTEGER;
		const rightTime = right.timestamp ?? Number.MIN_SAFE_INTEGER;
		if (leftTime !== rightTime) return rightTime - leftTime;
		return compareIds(left.id, right.id);
	});
}

/**
 * Split an ordered list into the rows a section shows and the number folded
 * into "and N more". `hidden` counts every row not rendered, so the folded
 * number always totals the section.
 */
export function collapseRows(
	rows: readonly TaskRow[],
	limit: number
): { visible: TaskRow[]; hidden: number } {
	const capped = Math.max(0, Math.floor(limit));
	return {
		visible: rows.slice(0, capped),
		hidden: Math.max(0, rows.length - capped)
	};
}

// ── the model ──────────────────────────────────────────────────────────────

function sourceStatus(state: SourceState<unknown> | undefined): 'answered' | 'failed' | 'absent' {
	if (!state) return 'absent';
	return state.error ? 'failed' : 'answered';
}

/** Catalog keys for the three deploy actions, derived from the engine kind. */
const APP_DEPLOY_LABEL_KEYS: Record<ReturnType<typeof actionOf>, string> = {
	install: 'taskCenter.kind.appInstall',
	update: 'taskCenter.kind.appUpdate',
	remove: 'taskCenter.kind.appRemove',
	unknown: 'taskCenter.kind.appDeploy'
};

const DEPLOY_OUTCOMES: Record<DeployJob['state'], TaskOutcome | null> = {
	running: null,
	succeeded: 'ok',
	refused: 'failed',
	failed: 'failed',
	cancelled: 'cancelled'
};

/**
 * App deploys (`jobs.list`, kind `apps.*`). The engine records them machine-wide,
 * so a deploy started from another tab or one that failed after the tab closed
 * shows up here — that is the whole reason this source exists.
 *
 * No percentage: a deploy reports steps, not bytes, and inventing a number from
 * "which step" would be a lie the operator could plan around. The row shows the
 * action, the app, and (when it failed) the engine's own sentence.
 */
export function appDeployRows(jobs: readonly DeployJob[]): TaskRow[] {
	const rows: TaskRow[] = [];
	for (const job of jobs) {
		const outcome = DEPLOY_OUTCOMES[job.state] ?? null;
		const running = job.state === 'running';
		// A cancelled deploy is someone else's decision, already settled; the row
		// still belongs in "recent" so it does not look like it never happened.
		rows.push({
			id: `app-deploy:${job.id}`,
			source: 'app-deploy',
			phase: running ? 'running' : 'recent',
			labelKey: APP_DEPLOY_LABEL_KEYS[actionOf(job.kind)],
			engineKind: job.kind,
			filesystem: 'apps',
			target: clean(job.target),
			detail: clean(job.error),
			href: TASK_SOURCE_HREF['app-deploy'],
			percent: null,
			outcome,
			timestamp: running ? unixOrNull(job.started_at) : unixOrNull(job.finished_at)
		});
	}
	return rows;
}
/**
 * Which slot in `TaskCenterSources` holds each source. The type tag is kebab-case
 * (`app-deploy`) because it is a catalog/URL identity; the interface key is
 * camelCase because it is a JS property. Without this map `sources[source]`
 * cannot be indexed, and the mismatch is a compile error rather than a silently
 * empty source.
 */
const PHOTO_BACKUP_LABEL_KEY = 'taskCenter.kind.photoBackup';

const PHOTO_BACKUP_OUTCOMES: Record<string, TaskOutcome> = {
	completed: 'ok',
	partial: 'failed',
	failed: 'failed',
	cancelled: 'cancelled'
};

/**
 * Phone-backup runs (`photos.backup.status`).
 *
 * A run is reported by the phone when it ends; there is no server-side job to
 * watch, so every row is "recent" and no row claims progress. `partial` reads as
 * failed because the operator has to look at it: some files were skipped or
 * failed, and the engine deliberately does not advance last_success_at.
 */
export function photoBackupRows(devices: readonly PhotoBackupDevice[]): TaskRow[] {
	const rows: TaskRow[] = [];
	for (const device of devices) {
		const run = device.last_run;
		if (!run) continue;
		rows.push({
			id: `photo-backup:${device.device_id}:${run.finished_at}`,
			source: 'photo-backup',
			phase: 'recent',
			labelKey: PHOTO_BACKUP_LABEL_KEY,
			engineKind: run.status,
			filesystem: null,
			target: clean(device.name) ?? clean(device.device_id),
			detail: null,
			href: TASK_SOURCE_HREF['photo-backup'],
			percent: null,
			outcome: PHOTO_BACKUP_OUTCOMES[run.status] ?? 'failed',
			timestamp: unixOrNull(run.finished_at)
		});
	}
	return rows;
}

const SOURCE_SLOT: Record<
	TaskSource,
	'operations' | 'backups' | 'snapshots' | 'downloads' | 'appDeploy' | 'photoBackup'
> = {
	operations: 'operations',
	backups: 'backups',
	snapshots: 'snapshots',
	downloads: 'downloads',
	'app-deploy': 'appDeploy',
	'photo-backup': 'photoBackup'
};
/**
 * Fold every source into the panel's model.
 *
 * Isolation is structural: each source is read through its own slot, so a
 * source that errored (or one an older engine does not implement at all) simply
 * contributes no rows while every other source keeps its own. `allFailed` is
 * only true when at least one source was asked and none answered — a shell that
 * has not called anything yet is "unknown", not "broken".
 */
export function buildTaskCenter(
	sources: TaskCenterSources,
	options: TaskCenterOptions = {}
): TaskCenterModel {
	const answered: TaskSource[] = [];
	const failed: TaskSource[] = [];
	const absent: TaskSource[] = [];
	for (const source of TASK_SOURCE_ORDER) {
		const status = sourceStatus(sources[SOURCE_SLOT[source]]);
		if (status === 'absent') absent.push(source);
		else if (status === 'failed') failed.push(source);
		else answered.push(source);
	}

	const profileNames = options.backupProfileNames ?? sources.backupProfileNames ?? null;
	const collected: TaskRow[] = [
		...operationRows(sources.operations?.data ?? []),
		...backupRows(sources.backups?.data ?? [], profileNames),
		...restoreRows(sources.snapshots?.data ?? []),
		...downloadRows(sources.downloads?.data ?? []),
		...appDeployRows(sources.appDeploy?.data ?? []),
		...photoBackupRows(sources.photoBackup?.data ?? [])
	];

	const running = sortRunning(collected.filter((row) => row.phase === 'running'));
	const recent = sortRecent(collected.filter((row) => row.phase === 'recent'));
	const failedCount = recent.filter((row) => row.outcome === 'failed').length;

	return {
		running,
		recent,
		runningCount: running.length,
		failedCount,
		hasFailure: failedCount > 0,
		answered,
		failed,
		absent,
		// Asked, and nothing came back. Sources that were never asked (absent)
		// are not evidence of a failure.
		allFailed: answered.length === 0 && failed.length > 0
	};
}

// ── display formatters ─────────────────────────────────────────────────────

export type Translator = (key: string, params?: Record<string, string | number>) => string;

/**
 * Compact age of a row's timestamp ("3m ago" / "3 分钟前").
 *
 * The four relative-age keys are shared with the Operations page
 * (`operations.ago*`): they are the same sentence in both languages, and a
 * second copy would be four more strings to keep in sync. Returns an empty
 * string for a row with no timestamp, so the caller can drop the element.
 */
export function formatTaskAge(
	timestamp: number | null | undefined,
	nowSeconds: number,
	t: Translator
): string {
	if (timestamp == null || !Number.isFinite(timestamp)) return '';
	const delta = Math.max(0, Math.floor(nowSeconds) - Math.floor(timestamp));
	if (delta < 60) return t('operations.agoSeconds', { n: delta });
	if (delta < 3600) return t('operations.agoMinutes', { n: Math.floor(delta / 60) });
	if (delta < 86400) return t('operations.agoHours', { n: Math.floor(delta / 3600) });
	return t('operations.agoDays', { n: Math.floor(delta / 86400) });
}

/**
 * The "which source did not answer" sentence's list: translated source names
 * joined with the locale's own separator ("," / "、").
 */
export function formatSourceList(sources: readonly TaskSource[], t: Translator): string {
	return sources
		.map((source) => t(TASK_SOURCE_LABEL_KEY[source]))
		.join(t('taskCenter.listSeparator'));
}
