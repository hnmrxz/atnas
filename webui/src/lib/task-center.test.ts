/**
 * The task centre's aggregation, really tested.
 *
 * Every fixture below is a payload as the engine serializes it, copied from the
 * schema in `engine/atnas-engine/src/registry/methods.rs` (or, for the two
 * sources whose shapes the UI already documents, from the view-model module the
 * owning page uses: `$lib/downloads.ts`, `$lib/snapshot-files.ts`):
 *
 *   `system.operations.list`          → `atnas_system::Operation`
 *   `backup.jobs.list`                → `atnas_backup::jobs::BackupJob`
 *   `downloads.list`                  → `DownloadJob` (`router/downloads.rs`)
 *   `snapshot_files.restore.status`   → `atnas_common::jobs::Job`
 *
 * The point of these tests is that the numbers the shell shows are arithmetic
 * over data the UI can already fetch — not a second, divergent reading of the
 * engine. What is NOT proven here (it needs a browser): the popover's focus
 * handoff, outside-press dismissal and the visual result.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { catalogs } from '$lib/i18n/catalogs';
import { i18n } from '$lib/i18n/i18n.svelte';
import type { BackupJob, Operation } from '$lib/types';
import type { DownloadJob } from '$lib/downloads';
import type { SnapshotRestoreJob } from '$lib/snapshot-files';
import type { DeployJob } from '$lib/app-deploy-activity';
import {
	backupRows,
	buildTaskCenter,
	appDeployRows,
	photoBackupRows,
	type PhotoBackupDevice,
	type PhotoBackupRun,
	collapseRows,
	downloadRows,
	formatSourceList,
	formatTaskAge,
	normalizePercent,
	operationRows,
	outcomeBadgeVariant,
	outcomeLabelKey,
	parseTimestamp,
	restoreRows,
	sortRecent,
	sortRunning,
	TASK_CENTER_RECENT_LIMIT,
	TASK_CENTER_RUNNING_LIMIT,
	TASK_SOURCE_HREF,
	TASK_SOURCE_LABEL_KEY,
	TASK_SOURCE_ORDER,
	type TaskRow
} from './task-center';

const NOW = 1_800_000_000; // 2027-01-15T08:00:00Z

afterEach(() => {
	i18n.set('en');
});

const t = (key: string, params?: Record<string, string | number>) => i18n.t(key, params);

// ── fixtures ───────────────────────────────────────────────────────────────

/** `system.operations.list`: a scrub 42 % through, as the engine reports it. */
const SCRUB_RUNNING: Operation = {
	kind: 'scrub',
	fs: 'tank',
	state: 'running',
	progress_percent: 42.4,
	detail: '42% — 1.2 GB scanned',
	control: 'cancel',
	run_id: 'run-1'
};

/** `system.operations.list`: an idle scrub row, i.e. the last run's outcome. */
const SCRUB_LAST_RUN_FAILED: Operation = {
	kind: 'scrub',
	fs: 'tank',
	state: 'idle',
	progress_percent: null,
	last_run_at: NOW - 600,
	last_duration_secs: 300,
	last_outcome: 'uncorrected',
	detail: 'Last run found uncorrected errors',
	control: 'start'
};

/** `system.operations.list`: a device evacuation in flight. */
const EVACUATE_RUNNING: Operation = {
	kind: 'evacuate',
	fs: 'boot',
	target: '/dev/sdg',
	state: 'running',
	progress_percent: null,
	detail: 'Draining sdg — 3.1 GB drained',
	control: 'cancel'
};

/** `system.operations.list`: an in-flight file copy (`kind: "copy"`). */
const COPY_RUNNING: Operation = {
	kind: 'copy',
	fs: 'tank',
	target: 'job-9f2',
	state: 'running',
	progress_percent: 12,
	detail: 'Copying files to tank — 120 MB of 1.0 GB',
	control: 'none'
};

/** `system.operations.list`: settings rows that are not work in progress. */
const RECONCILE_IDLE: Operation = {
	kind: 'reconcile',
	fs: 'tank',
	state: 'idle',
	detail: 'Enabled',
	control: 'pause'
};

const COPYGC_ACTIVE: Operation = {
	kind: 'copygc',
	fs: 'tank',
	state: 'active',
	detail: 'Running — 640 MB moved',
	control: 'pause'
};

const EVACUATE_IDLE: Operation = {
	kind: 'evacuate',
	fs: 'boot',
	state: 'idle',
	target: '/dev/sdg',
	detail: 'Drained sdg, ready to remove',
	control: 'cancel'
};

/** `backup.jobs.list`: a run in flight for profile `p1`. */
const BACKUP_RUNNING: BackupJob = {
	id: 'b-1',
	profile_id: 'p1',
	kind: 'run_backup',
	state: 'running',
	created_at: '2027-01-15T07:55:00Z',
	started_at: '2027-01-15T07:55:01Z',
	progress: 'scanning 1204 files'
};

/** `backup.jobs.list`: a failed check, with the operator-facing message. */
const BACKUP_FAILED: BackupJob = {
	id: 'b-2',
	profile_id: 'p2',
	kind: 'check_repo',
	state: 'failed',
	created_at: '2027-01-15T06:00:00Z',
	started_at: '2027-01-15T06:00:01Z',
	finished_at: '2027-01-15T06:05:00Z',
	error: 'repository is locked'
};

const BACKUP_SUCCEEDED: BackupJob = {
	id: 'b-3',
	profile_id: 'p1',
	kind: 'run_backup',
	state: 'succeeded',
	created_at: '2027-01-15T05:00:00Z',
	started_at: '2027-01-15T05:00:01Z',
	finished_at: '2027-01-15T05:30:00Z',
	result: { bytes_added: 1024 }
};

const BACKUP_RESTORE_RUNNING: BackupJob = {
	id: 'b-4',
	profile_id: 'p1',
	kind: 'restore',
	state: 'running',
	created_at: '2027-01-15T07:58:00Z',
	started_at: '2027-01-15T07:58:01Z',
	progress_fraction: 0.37
};

/** `downloads.list`: an active transfer with a known Content-Length. */
const DOWNLOAD_ACTIVE: DownloadJob = {
	id: 'd-1',
	url: 'https://example.org/big.iso',
	directory: '/fs/tank/iso',
	filename: 'big.iso',
	path: '/fs/tank/iso/big.iso',
	filesystem: 'tank',
	state: 'downloading',
	bytes_done: 250,
	bytes_total: 1000,
	error: null,
	started_at: NOW - 120,
	finished_at: null,
	cancel_requested: false
};

/** `downloads.list`: a finished transfer the origin sent no length for. */
const DOWNLOAD_DONE_UNKNOWN_SIZE: DownloadJob = {
	...DOWNLOAD_ACTIVE,
	id: 'd-2',
	filename: 'page.html',
	path: '/fs/tank/iso/page.html',
	state: 'done',
	bytes_done: 512,
	bytes_total: null,
	started_at: NOW - 600,
	finished_at: NOW - 500
};

const DOWNLOAD_FAILED: DownloadJob = {
	...DOWNLOAD_ACTIVE,
	id: 'd-3',
	filename: 'gone.iso',
	path: '/fs/tank/iso/gone.iso',
	state: 'failed',
	bytes_done: 0,
	bytes_total: null,
	error: 'origin returned 404',
	started_at: NOW - 900,
	finished_at: NOW - 800
};

const DOWNLOAD_CANCELLED: DownloadJob = {
	...DOWNLOAD_ACTIVE,
	id: 'd-4',
	state: 'queued',
	bytes_done: 0,
	bytes_total: null,
	error: null,
	started_at: NOW - 30
};

/** `snapshot_files.restore.status`: `atnas_common::jobs::Job` in flight. */
const RESTORE_RUNNING: SnapshotRestoreJob = {
	id: 'r-1',
	kind: 'files.copy',
	filesystem: 'tank',
	target: '/fs/tank/photos',
	state: 'running',
	started_at: NOW - 60,
	finished_at: null,
	error: null,
	cancel_requested: false,
	progress: { bytes_done: 40, bytes_total: 100, current: 'a.jpg', errors: [], error_count: 0 }
};

const RESTORE_FAILED: SnapshotRestoreJob = {
	id: 'r-2',
	kind: 'files.copy',
	filesystem: 'tank',
	target: '/fs/tank/docs',
	state: 'failed',
	started_at: NOW - 3000,
	finished_at: NOW - 2000,
	error: 'destination exists',
	cancel_requested: false,
	progress: null
};

const RESTORE_REFUSED: SnapshotRestoreJob = {
	...RESTORE_FAILED,
	id: 'r-3',
	state: 'refused'
};

const RESTORE_CANCELLED: SnapshotRestoreJob = {
	...RESTORE_FAILED,
	id: 'r-4',
	state: 'cancelled'
};

function rowIds(rows: readonly TaskRow[]): string[] {
	return rows.map((row) => row.id);
}

// ── normalisation, one source at a time ────────────────────────────────────

describe('operations → rows', () => {
	it('turns a running scrub into a running row with its progress and its page', () => {
		const [row] = operationRows([SCRUB_RUNNING]);
		expect(row).toMatchObject({
			source: 'operations',
			phase: 'running',
			labelKey: 'operations.kindScrub',
			engineKind: 'scrub',
			filesystem: 'tank',
			target: null,
			percent: 42,
			href: '/operations',
			outcome: null
		});
		// The engine's own sentence is kept: it is server data, not UI copy.
		expect(row.detail).toBe('42% — 1.2 GB scanned');
	});

	it('keeps the device path as the target of an evacuation', () => {
		const [row] = operationRows([EVACUATE_RUNNING]);
		expect(row.labelKey).toBe('operations.kindEvacuate');
		expect(row.target).toBe('/dev/sdg');
		expect(row.percent).toBeNull();
	});

	it('drops a file copy’s opaque job id from the target, keeping the engine detail', () => {
		// `system.operations.list` reports the copy job id in `target`, which is
		// not a path a user can act on; the detail sentence already names where
		// the bytes are going.
		const [row] = operationRows([COPY_RUNNING]);
		expect(row.labelKey).toBe('operations.kindCopy');
		expect(row.filesystem).toBe('tank');
		expect(row.target).toBeNull();
		expect(row.detail).toBe('Copying files to tank — 120 MB of 1.0 GB');
		// ... but the id still makes the row's identity unique and stable.
		expect(row.id).toBe('operations:copy:tank:job-9f2');
	});

	it('treats reconcile/copygc "active" as running and "idle"/"paused" as not work', () => {
		const rows = operationRows([COPYGC_ACTIVE, RECONCILE_IDLE, EVACUATE_IDLE]);
		expect(rowIds(rows)).toEqual(['operations:copygc:tank:']);
		expect(rows[0].phase).toBe('running');
	});

	it('turns an idle scrub row into a recent row carrying the last outcome', () => {
		const [row] = operationRows([SCRUB_LAST_RUN_FAILED]);
		expect(row).toMatchObject({
			id: 'operations:scrub:tank:last',
			phase: 'recent',
			outcome: 'failed',
			timestamp: NOW - 600,
			percent: null,
			href: '/operations'
		});
	});

	it('maps every wire scrub outcome, and a clean run is not a failure', () => {
		const clean = operationRows([{ ...SCRUB_LAST_RUN_FAILED, last_outcome: 'ok' }]);
		const corrected = operationRows([{ ...SCRUB_LAST_RUN_FAILED, last_outcome: 'corrected' }]);
		const cancelled = operationRows([{ ...SCRUB_LAST_RUN_FAILED, last_outcome: 'cancelled' }]);
		const hard = operationRows([{ ...SCRUB_LAST_RUN_FAILED, last_outcome: 'failed' }]);
		expect(clean[0].outcome).toBe('ok');
		expect(corrected[0].outcome).toBe('ok');
		expect(cancelled[0].outcome).toBe('cancelled');
		expect(hard[0].outcome).toBe('failed');
	});

	it('does not invent a recent row for a scrub that never ran', () => {
		expect(operationRows([{ ...SCRUB_LAST_RUN_FAILED, last_run_at: null }])).toEqual([]);
	});

	it('keeps an unknown engine kind but has no label key for it', () => {
		const [row] = operationRows([{ ...SCRUB_RUNNING, kind: 'teleport' }]);
		expect(row.labelKey).toBeNull();
		expect(row.engineKind).toBe('teleport');
	});
});

describe('backup jobs → rows', () => {
	const names = { p1: 'Nightly to NAS', p2: 'Offsite restic' };

	it('names the profile instead of showing its id, and parses the RFC3339 start', () => {
		const [row] = backupRows([BACKUP_RUNNING], names);
		expect(row).toMatchObject({
			id: 'backups:b-1',
			phase: 'running',
			labelKey: 'taskCenter.kind.backupRun',
			target: 'Nightly to NAS',
			href: '/backups',
			percent: null,
			// The job only knows its profile id; the filesystem is not part of it.
			filesystem: null
		});
		expect(row.detail).toBe('scanning 1204 files');
		expect(row.timestamp).toBe(parseTimestamp('2027-01-15T07:55:01Z'));
	});

	it('falls back to the profile id when backup.profile.list did not answer', () => {
		const [row] = backupRows([BACKUP_FAILED], null);
		expect(row.target).toBe('p2');
	});

	it('turns a failed job into a failed recent row with the engine error as its detail', () => {
		const [row] = backupRows([BACKUP_FAILED], names);
		expect(row).toMatchObject({ phase: 'recent', outcome: 'failed', labelKey: 'taskCenter.kind.backupCheck' });
		expect(row.detail).toBe('repository is locked');
		expect(row.timestamp).toBe(parseTimestamp('2027-01-15T06:05:00Z'));
	});

	it('a succeeded job is a clean recent row', () => {
		const [row] = backupRows([BACKUP_SUCCEEDED], names);
		expect(row.outcome).toBe('ok');
		expect(row.phase).toBe('recent');
	});

	it('converts a restore’s 0-1 fraction into a percentage', () => {
		const [row] = backupRows([BACKUP_RESTORE_RUNNING], names);
		expect(row.percent).toBe(37);
		expect(row.labelKey).toBe('taskCenter.kind.backupRestore');
	});
});

describe('downloads → rows', () => {
	it('reports the bytes-based percentage of an active transfer', () => {
		const [row] = downloadRows([DOWNLOAD_ACTIVE]);
		expect(row).toMatchObject({
			id: 'downloads:d-1',
			phase: 'running',
			labelKey: 'taskCenter.kind.download',
			filesystem: 'tank',
			target: '/fs/tank/iso/big.iso',
			percent: 25,
			href: '/downloads',
			outcome: null
		});
	});

	it('treats a queued transfer as running work', () => {
		const [row] = downloadRows([DOWNLOAD_CANCELLED]);
		expect(row.phase).toBe('running');
		expect(row.percent).toBeNull();
	});

	it('leaves the percentage unknown when the origin sent no length', () => {
		const [row] = downloadRows([DOWNLOAD_DONE_UNKNOWN_SIZE]);
		expect(row.phase).toBe('recent');
		expect(row.outcome).toBe('ok');
		expect(row.percent).toBeNull();
		expect(row.timestamp).toBe(NOW - 500);
	});

	it('surfaces the engine error of a failed transfer', () => {
		const [row] = downloadRows([DOWNLOAD_FAILED]);
		expect(row.outcome).toBe('failed');
		expect(row.detail).toBe('origin returned 404');
	});

	it('marks a removed/queued-cancel candidate as cancelled once the engine says so', () => {
		const [row] = downloadRows([{ ...DOWNLOAD_ACTIVE, id: 'd-5', state: 'cancelled' }]);
		expect(row.outcome).toBe('cancelled');
		expect(row.phase).toBe('recent');
	});
});

describe('snapshot restores → rows', () => {
	it('reports a running restore with its byte progress and destination', () => {
		const [row] = restoreRows([RESTORE_RUNNING]);
		expect(row).toMatchObject({
			id: 'snapshots:r-1',
			phase: 'running',
			labelKey: 'taskCenter.kind.snapshotRestore',
			filesystem: 'tank',
			target: '/fs/tank/photos',
			percent: 40,
			href: '/snapshots',
			engineKind: 'files.copy'
		});
	});

	it('counts failed and refused as failures, cancelled as an operator decision', () => {
		const [failed] = restoreRows([RESTORE_FAILED]);
		const [refused] = restoreRows([RESTORE_REFUSED]);
		const [cancelled] = restoreRows([RESTORE_CANCELLED]);
		expect(failed.outcome).toBe('failed');
		expect(refused.outcome).toBe('failed');
		expect(cancelled.outcome).toBe('cancelled');
		expect(failed.detail).toBe('destination exists');
		expect(cancelled.detail).toBe('destination exists');
	});

	it('a succeeded restore is clean', () => {
		const [row] = restoreRows([{ ...RESTORE_FAILED, id: 'r-5', state: 'succeeded', error: null }]);
		expect(row.outcome).toBe('ok');
	});
});

// ── ordering ───────────────────────────────────────────────────────────────

function row(overrides: Partial<TaskRow> & Pick<TaskRow, 'id' | 'source' | 'phase'>): TaskRow {
	return {
		labelKey: null,
		engineKind: 'test',
		filesystem: null,
		target: null,
		detail: null,
		href: '/operations',
		percent: null,
		outcome: null,
		timestamp: null,
		...overrides
	};
}

describe('ordering: running before recent', () => {
	it('never mixes the two sections, whatever the sources are', () => {
		const model = buildTaskCenter({
			operations: { data: [SCRUB_RUNNING] },
			backups: { data: [BACKUP_FAILED] },
			downloads: { data: [DOWNLOAD_ACTIVE] },
			snapshots: { data: [RESTORE_FAILED] }
		});
		expect(model.running.every((entry) => entry.phase === 'running')).toBe(true);
		expect(model.recent.every((entry) => entry.phase === 'recent')).toBe(true);
		expect(model.running).toHaveLength(2); // scrub + download
		expect(model.recent).toHaveLength(2); // failed backup + failed restore
	});

	it('orders running rows by source, then oldest first', () => {
		const rows = sortRunning([
			row({ id: 'd', source: 'downloads', phase: 'running', timestamp: 10 }),
			row({ id: 'o2', source: 'operations', phase: 'running', timestamp: 20 }),
			row({ id: 'b', source: 'backups', phase: 'running', timestamp: 15 }),
			row({ id: 'o1', source: 'operations', phase: 'running', timestamp: 5 })
		]);
		expect(rowIds(rows)).toEqual(['o1', 'o2', 'b', 'd']);
	});

	it('sorts a running row with no start time last within its source', () => {
		const rows = sortRunning([
			row({ id: 'untimed', source: 'operations', phase: 'running' }),
			row({ id: 'timed', source: 'operations', phase: 'running', timestamp: 99 })
		]);
		expect(rowIds(rows)).toEqual(['timed', 'untimed']);
	});

	it('orders recent rows newest first, with no finish time last', () => {
		const rows = sortRecent([
			row({ id: 'old', source: 'backups', phase: 'recent', timestamp: 1 }),
			row({ id: 'none', source: 'downloads', phase: 'recent' }),
			row({ id: 'new', source: 'snapshots', phase: 'recent', timestamp: 9 })
		]);
		expect(rowIds(rows)).toEqual(['new', 'old', 'none']);
	});

	it('uses the id as the tie-breaker so two polls never swap places', () => {
		expect(rowIds(sortRunning([
			row({ id: 'b', source: 'operations', phase: 'running', timestamp: 5 }),
			row({ id: 'a', source: 'operations', phase: 'running', timestamp: 5 })
		]))).toEqual(['a', 'b']);
		expect(rowIds(sortRecent([
			row({ id: 'b', source: 'operations', phase: 'recent', timestamp: 5 }),
			row({ id: 'a', source: 'operations', phase: 'recent', timestamp: 5 })
		]))).toEqual(['a', 'b']);
	});
});

// ── the badge ──────────────────────────────────────────────────────────────

describe('badge arithmetic', () => {
	it('counts every running row, including ones the panel folds away', () => {
		const operations = Array.from({ length: TASK_CENTER_RUNNING_LIMIT + 3 }, (_, index) => ({
			...SCRUB_RUNNING,
			fs: `pool${index}`
		}));
		const model = buildTaskCenter({ operations: { data: operations } });
		expect(model.runningCount).toBe(TASK_CENTER_RUNNING_LIMIT + 3);
		expect(model.running).toHaveLength(TASK_CENTER_RUNNING_LIMIT + 3);
	});

	it('does not count recent rows in the running count', () => {
		const model = buildTaskCenter({
			operations: { data: [SCRUB_LAST_RUN_FAILED] },
			backups: { data: [BACKUP_SUCCEEDED] }
		});
		expect(model.runningCount).toBe(0);
		expect(model.recent).toHaveLength(2);
	});

	it('flags a failure only for a failed recent row — not cancelled, not clean', () => {
		const cancelled = buildTaskCenter({
			downloads: { data: [{ ...DOWNLOAD_ACTIVE, id: 'x', state: 'cancelled' }] }
		});
		const clean = buildTaskCenter({ backups: { data: [BACKUP_SUCCEEDED] } });
		const failed = buildTaskCenter({ backups: { data: [BACKUP_FAILED] } });
		expect(cancelled.hasFailure).toBe(false);
		expect(clean.hasFailure).toBe(false);
		expect(failed.hasFailure).toBe(true);
		expect(failed.failedCount).toBe(1);
	});

	it('reports a failure even with nothing running', () => {
		const model = buildTaskCenter({ downloads: { data: [DOWNLOAD_FAILED] } });
		expect(model.runningCount).toBe(0);
		expect(model.failedCount).toBe(1);
		expect(model.hasFailure).toBe(true);
	});
});

// ── folding ────────────────────────────────────────────────────────────────

describe('collapsing rows into "and N more"', () => {
	const rows = Array.from({ length: 7 }, (_, index) =>
		row({ id: `r${index}`, source: 'operations', phase: 'running' })
	);

	it('renders the limit and counts exactly the rest', () => {
		const folded = collapseRows(rows, 4);
		expect(folded.visible).toHaveLength(4);
		expect(folded.hidden).toBe(3);
	});

	it('counts every row when the limit is zero', () => {
		expect(collapseRows(rows, 0)).toEqual({ visible: [], hidden: 7 });
	});

	it('hides nothing when the list fits', () => {
		expect(collapseRows(rows, 7).hidden).toBe(0);
		expect(collapseRows(rows, 99).hidden).toBe(0);
	});

	it('never hides rows from the model — only from the section', () => {
		const model = buildTaskCenter({
			operations: { data: Array.from({ length: 6 }, (_, index) => ({ ...SCRUB_RUNNING, fs: `p${index}` })) }
		});
		expect(model.running).toHaveLength(6);
		expect(collapseRows(model.running, TASK_CENTER_RUNNING_LIMIT).hidden).toBe(2);
		expect(collapseRows(model.recent, TASK_CENTER_RECENT_LIMIT).visible).toEqual([]);
	});
});

// ── source isolation ───────────────────────────────────────────────────────

describe('one failing source never blanks the panel', () => {
	it('keeps the healthy source’s rows when another source errors', () => {
		const model = buildTaskCenter({
			operations: { data: [SCRUB_RUNNING] },
			downloads: { data: null, error: 'unknown method downloads.list' }
		});
		expect(rowIds(model.running)).toEqual(['operations:scrub:tank:']);
		expect(model.answered).toEqual(['operations']);
		expect(model.failed).toEqual(['downloads']);
		expect(model.allFailed).toBe(false);
		expect(model.hasFailure).toBe(false);
	});

	it('treats a source it could not even ask as absent, not as a failure', () => {
		const model = buildTaskCenter({ operations: { data: [SCRUB_RUNNING] } });
		expect(model.answered).toEqual(['operations']);
		expect(model.failed).toEqual([]);
		expect(model.absent).toEqual(['backups', 'snapshots', 'downloads', 'app-deploy', 'photo-backup']);
		expect(model.running).toHaveLength(1);
		expect(model.allFailed).toBe(false);
	});

	it('keeps stale rows from a source that failed after answering before', () => {
		const model = buildTaskCenter({
			backups: { data: [BACKUP_SUCCEEDED], error: 'Request timed out' }
		});
		expect(model.recent).toHaveLength(1);
		expect(model.failed).toEqual(['backups']);
		expect(model.answered).toEqual([]);
	});

	it('reports "nothing answered" only when at least one source was asked', () => {
		const allDown = buildTaskCenter({
			operations: { data: null, error: 'down' },
			backups: { data: null, error: 'down' },
			snapshots: { data: null, error: 'down' },
			downloads: { data: null, error: 'down' }
		});
		expect(allDown.allFailed).toBe(true);
		expect(allDown.running).toEqual([]);

		const untouched = buildTaskCenter({});
		expect(untouched.allFailed).toBe(false);
		expect(untouched.absent).toEqual(TASK_SOURCE_ORDER);
	});

	it('survives an empty payload from every source', () => {
		const model = buildTaskCenter({
			operations: { data: [] },
			backups: { data: [] },
			snapshots: { data: [] },
			downloads: { data: [] },
			appDeploy: { data: [] },
			photoBackup: { data: [] }
		});
		expect(model.running).toEqual([]);
		expect(model.recent).toEqual([]);
		expect(model.runningCount).toBe(0);
		expect(model.allFailed).toBe(false);
		expect(model.answered).toEqual([...TASK_SOURCE_ORDER]);
	});
});

// ── value normalisation ────────────────────────────────────────────────────

describe('percent and timestamp normalisation', () => {
	it('rounds and clamps a percentage', () => {
		expect(normalizePercent(42.4)).toBe(42);
		expect(normalizePercent(42.6)).toBe(43);
		expect(normalizePercent(-1)).toBe(0);
		expect(normalizePercent(101)).toBe(100);
	});

	it('treats a missing or non-finite percentage as unknown, not as zero', () => {
		expect(normalizePercent(null)).toBeNull();
		expect(normalizePercent(undefined)).toBeNull();
		expect(normalizePercent(Number.NaN)).toBeNull();
	});

	it('parses an RFC3339 stamp and rejects anything else', () => {
		expect(parseTimestamp('1970-01-01T00:00:10Z')).toBe(10);
		expect(parseTimestamp('2027-01-15T08:00:00Z')).toBe(NOW);
		expect(parseTimestamp('not a date')).toBeNull();
		expect(parseTimestamp('')).toBeNull();
		expect(parseTimestamp(null)).toBeNull();
	});

	it('never produces a NaN timestamp from a malformed job', () => {
		const [row] = backupRows([{ ...BACKUP_SUCCEEDED, finished_at: 'yesterday' }], null);
		expect(row.timestamp).toBeNull();
	});
});

// ── display helpers ────────────────────────────────────────────────────────

describe('age and source-list formatters resolve through the catalog', () => {
	it('renders a compact age in English', () => {
		i18n.set('en');
		expect(formatTaskAge(NOW - 30, NOW, t)).toBe('30s ago');
		expect(formatTaskAge(NOW - 300, NOW, t)).toBe('5m ago');
		expect(formatTaskAge(NOW - 7200, NOW, t)).toBe('2h ago');
		expect(formatTaskAge(NOW - 172800, NOW, t)).toBe('2d ago');
	});

	it('renders the same age in Chinese', () => {
		i18n.set('zh-CN');
		expect(formatTaskAge(NOW - 300, NOW, t)).toBe('5 分钟前');
		expect(formatTaskAge(NOW - 7200, NOW, t)).toBe('2 小时前');
	});

	it('returns nothing for a row with no timestamp, and never a negative age', () => {
		expect(formatTaskAge(null, NOW, t)).toBe('');
		expect(formatTaskAge(undefined, NOW, t)).toBe('');
		expect(formatTaskAge(NOW + 500, NOW, t)).toBe('0s ago');
	});

	it('joins source names with the locale’s own separator', () => {
		i18n.set('en');
		expect(formatSourceList(['backups', 'downloads'], t)).toBe('Backups, Downloads');
		i18n.set('zh-CN');
		expect(formatSourceList(['backups', 'downloads'], t)).toBe('备份、下载');
	});

	it('maps every outcome to a label key and a badge variant', () => {
		expect(outcomeLabelKey('ok')).toBe('taskCenter.outcome.ok');
		expect(outcomeLabelKey('failed')).toBe('taskCenter.outcome.failed');
		expect(outcomeLabelKey('cancelled')).toBe('taskCenter.outcome.cancelled');
		expect(outcomeBadgeVariant('ok')).toBe('secondary');
		expect(outcomeBadgeVariant('failed')).toBe('destructive');
		expect(outcomeBadgeVariant('cancelled')).toBe('outline');
	});
});

// ── every key this feature names exists in both locales ────────────────────

describe('the task centre’s catalog keys', () => {
	const HERE = join(process.cwd(), 'src', 'lib');
	const sources = [
		join(HERE, 'task-center.ts'),
		join(HERE, 'components', 'TaskCenter.svelte')
	].map((path) => readFileSync(path, 'utf8'));

	/** Every `taskCenter.*` / reused key the two files name as a literal. */
	const referenced = new Set<string>();
	for (const source of sources) {
		for (const match of source.matchAll(/'((?:taskCenter|operations|common)\.[A-Za-z0-9.]+)'/g)) {
			referenced.add(match[1]);
		}
	}

	it('finds the keys it claims to check (guards against a silent empty scan)', () => {
		expect(referenced.size).toBeGreaterThan(15);
		expect([...referenced]).toContain('taskCenter.trigger');
	});

	it('every referenced key exists in both catalogs', () => {
		for (const key of [...referenced].sort()) {
			expect(catalogs.en[key], `en/${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `zh-CN/${key}`).toBeTruthy();
		}
	});

	it('every key the code composes from a template exists too', () => {
		// `taskCenter.outcome.${outcome}` and the source labels are built at
		// runtime, so the literal scan above cannot see them.
		for (const outcome of ['ok', 'failed', 'cancelled'] as const) {
			const key = outcomeLabelKey(outcome);
			expect(catalogs.en[key], `en/${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `zh-CN/${key}`).toBeTruthy();
		}
		for (const source of TASK_SOURCE_ORDER) {
			const key = TASK_SOURCE_LABEL_KEY[source];
			expect(catalogs.en[key], `en/${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `zh-CN/${key}`).toBeTruthy();
		}
	});

	it('translates the new shell strings rather than copying English into zh-CN', () => {
		// Two keys are locale-neutral by nature: the percent sign reads the same
		// in both languages, and the list separator is punctuation. Everything
		// else must be real Chinese, not an English copy-paste.
		const NEUTRAL = new Set(['taskCenter.percent', 'taskCenter.listSeparator']);
		const added = [...referenced].filter((key) => key.startsWith('taskCenter.'));
		expect(added.length).toBeGreaterThan(10);
		for (const key of added.filter((entry) => !NEUTRAL.has(entry))) {
			expect(catalogs['zh-CN'][key], `${key} was left in English`).not.toBe(catalogs.en[key]);
			expect(catalogs['zh-CN'][key], `${key} has no Chinese`).toMatch(/[\u4e00-\u9fff]/);
		}
		// The separator is not English punctuation either.
		expect(catalogs['zh-CN']['taskCenter.listSeparator']).toBe('、');
	});

	it('deep-links to the six pages that own the work', () => {
		expect(TASK_SOURCE_HREF).toEqual({
			operations: '/operations',
			backups: '/backups',
			snapshots: '/snapshots',
			downloads: '/downloads',
			'app-deploy': '/apps',
			'photo-backup': '/photos'
		});
	});
});

// ── app deploys (`jobs.list`, kind `apps.*`) ───────────────────────────────
//
// These rows come from the engine's job registry, which is also what the app
// centre's strip shows. The point of the tests below is that a deploy started in
// another tab, or one that failed after this tab was closed, lands in the panel
// with its own action label and without pretending to know a percentage.

const deploy = (over: Partial<DeployJob>): DeployJob => ({
	id: 'd0',
	kind: 'apps.template.install',
	target: 'jellyfin',
	state: 'running',
	started_at: NOW - 20,
	finished_at: null,
	error: null,
	...over
});

describe('app deploys in the task centre', () => {
	it('maps every engine state to a phase and an outcome', () => {
		const rows = appDeployRows([
			deploy({ id: 'run' }),
			deploy({ id: 'ok', state: 'succeeded', finished_at: NOW - 10 }),
			deploy({ id: 'failed', state: 'failed', finished_at: NOW - 30, error: 'pull failed' }),
			deploy({ id: 'refused', state: 'refused', finished_at: NOW - 40, error: 'template removed' }),
			deploy({ id: 'cancelled', state: 'cancelled', finished_at: NOW - 50 })
		]);
		const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
		expect(byId['app-deploy:run'].phase).toBe('running');
		expect(byId['app-deploy:run'].outcome).toBeNull();
		expect(byId['app-deploy:ok'].outcome).toBe('ok');
		expect(byId['app-deploy:failed'].outcome).toBe('failed');
		// A refusal is a decision the engine made, not a no-op: it reads as a failure
		// because the operator needs to see why the deploy did not happen.
		expect(byId['app-deploy:refused'].outcome).toBe('failed');
		expect(byId['app-deploy:cancelled'].outcome).toBe('cancelled');
	});

	it('takes the action label from the engine kind', () => {
		const labels = appDeployRows([
			deploy({ id: 'a', kind: 'apps.template.install' }),
			deploy({ id: 'b', kind: 'apps.update' }),
			deploy({ id: 'c', kind: 'apps.remove' }),
			deploy({ id: 'd', kind: 'apps.whatever' })
		]).map((row) => row.labelKey);
		expect(labels).toEqual([
			'taskCenter.kind.appInstall',
			'taskCenter.kind.appUpdate',
			'taskCenter.kind.appRemove',
			'taskCenter.kind.appDeploy'
		]);
	});

	it('never invents a percentage and links to the app centre', () => {
		const rows = appDeployRows([deploy({ id: 'x' })]);
		expect(rows[0].percent).toBeNull();
		expect(rows[0].href).toBe('/apps');
		expect(rows[0].filesystem).toBe('apps');
		expect(rows[0].target).toBe('jellyfin');
	});

	it('a running deploy shows in the badge, a failure in the recent list', () => {
		const model = buildTaskCenter({
			appDeploy: {
				data: [
					deploy({ id: 'run' }),
					deploy({ id: 'bad', state: 'failed', finished_at: NOW - 30, error: 'pull failed' })
				]
			}
		});
		expect(model.runningCount).toBe(1);
		expect(model.running[0].source).toBe('app-deploy');
		expect(model.recent[0].id).toBe('app-deploy:bad');
		expect(model.recent[0].detail).toBe('pull failed');
		expect(model.failedCount).toBe(1);
		expect(model.hasFailure).toBe(true);
		expect(model.answered).toEqual(['app-deploy']);
	});

	it('a deploy source that errors does not touch the others', () => {
		const model = buildTaskCenter({
			appDeploy: { data: null, error: 'unknown method jobs.list' },
			downloads: { data: [DOWNLOAD_FAILED] }
		});
		expect(model.failed).toEqual(['app-deploy']);
		expect(model.recent.map((row) => row.source)).toEqual(['downloads']);
	});
});
// ── phone backups (`photos.backup.status`) ─────────────────────────────
//
// The engine has no server-side job for a phone backup: the phone reports the run
// when it ends. These tests pin the consequence — every row is "recent", nothing
// claims progress, and `partial` reads as a failure the operator must look at.

const phoneRun = (over: Partial<PhotoBackupRun> = {}): PhotoBackupRun => ({
	status: 'completed',
	started_at: NOW - 120,
	finished_at: NOW - 60,
	uploaded: 10,
	skipped: 1,
	duplicates: 2,
	failed: 0,
	bytes_uploaded: 1024,
	...over
});

const phoneDevice = (over: Partial<PhotoBackupDevice> = {}): PhotoBackupDevice => ({
	device_id: 'dev-1',
	name: 'Pixel',
	created_at: NOW - 86400,
	last_seen_at: NOW - 60,
	last_success_at: NOW - 60,
	last_run: phoneRun(),
	...over
});

describe('phone backups in the task centre', () => {
	it('maps every run status to an outcome, and partial reads as failed', () => {
		const rows = photoBackupRows([
			phoneDevice({ device_id: 'a', last_run: phoneRun({ status: 'completed' }) }),
			phoneDevice({ device_id: 'b', last_run: phoneRun({ status: 'partial' }) }),
			phoneDevice({ device_id: 'c', last_run: phoneRun({ status: 'failed' }) }),
			phoneDevice({ device_id: 'd', last_run: phoneRun({ status: 'cancelled' }) })
		]);
		expect(rows.map((row) => row.outcome)).toEqual(['ok', 'failed', 'failed', 'cancelled']);
	});

	it('is a recent row that never claims progress, and links to /photos', () => {
		const [row] = photoBackupRows([phoneDevice()]);
		expect(row.phase).toBe('recent');
		expect(row.percent).toBeNull();
		expect(row.href).toBe('/photos');
		expect(row.labelKey).toBe('taskCenter.kind.photoBackup');
		expect(row.target).toBe('Pixel');
	});

	it('skips a device that has never run, and keeps the id stable for one run', () => {
		expect(photoBackupRows([phoneDevice({ last_run: null })])).toEqual([]);
		const first = photoBackupRows([phoneDevice()])[0].id;
		expect(first).toBe(`photo-backup:dev-1:${NOW - 60}`);
		expect(photoBackupRows([phoneDevice()])[0].id).toBe(first);
	});

	it('a failing photo-backup run does not blank the other sources', () => {
		const model = buildTaskCenter({
			photoBackup: { data: [phoneDevice({ last_run: phoneRun({ status: 'failed' }) })] },
			downloads: { data: [DOWNLOAD_FAILED] }
		});
		expect(model.recent.map((row) => row.source).sort()).toEqual(['downloads', 'photo-backup']);
		expect(model.failed).toEqual([]);
		expect(model.hasFailure).toBe(true);
	});
});
