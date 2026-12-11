import { describe, expect, it } from 'vitest';
import {
	activeRestoreJob,
	backupFailureSummary,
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
	wholeRestoreRequest
} from './backups-view-state';
import type {
	BackupJob,
	BackupProfile,
	BackupRunResult,
	BackupSnapshot,
	BackupTarget
} from './types';

function job(overrides: Partial<BackupJob> = {}): BackupJob {
	return {
		id: 'job-1',
		profile_id: 'p1',
		kind: 'run_backup',
		state: 'running',
		created_at: '2026-12-11T10:00:00Z',
		started_at: '2026-12-11T10:00:01Z',
		finished_at: null,
		progress: null,
		progress_fraction: null,
		result: null,
		error: null,
		...overrides
	};
}

const LOCAL: BackupTarget = { type: 'local', path: '/fs/first/backups' };

function profile(overrides: Partial<BackupProfile> = {}): BackupProfile {
	return {
		id: 'p1',
		name: 'Nightly',
		enabled: true,
		sources: ['/fs/first/data'],
		target: LOCAL,
		schedule: '0 3 * * *',
		retention: {
			keep_last: 7,
			keep_daily: 7,
			keep_weekly: 4,
			keep_monthly: 6,
			keep_yearly: 2
		},
		snapshot_before: true,
		repo_initialized: true,
		last_run: null,
		...overrides
	};
}

function run(overrides: Partial<BackupRunResult> = {}): BackupRunResult {
	return {
		timestamp: '2026-12-11T03:00:00Z',
		success: true,
		message: 'Backup completed',
		duration_secs: 42,
		bytes_added: 1024,
		files_new: 3,
		files_changed: 1,
		snapshot_id: 'snap-a',
		...overrides
	};
}

function snapshot(id: string, time: string, overrides: Partial<BackupSnapshot> = {}): BackupSnapshot {
	return {
		id,
		time,
		hostname: 'atnas',
		paths: ['/fs/first/data'],
		tags: [],
		...overrides
	};
}

describe('the engine job registry is the only job state', () => {
	it('only pending and running are active; nothing here can cancel a job', () => {
		expect(isActiveJob(job({ state: 'pending' }))).toBe(true);
		expect(isActiveJob(job({ state: 'running' }))).toBe(true);
		expect(isActiveJob(job({ state: 'succeeded' }))).toBe(false);
		expect(isActiveJob(job({ state: 'failed' }))).toBe(false);
	});

	it('never invents a progress percentage for a job that reports none', () => {
		expect(jobPercent(job({ kind: 'run_backup', progress_fraction: null }))).toBeNull();
		expect(jobPercent(job({ kind: 'restore', progress_fraction: 0 }))).toBe(0);
		expect(jobPercent(job({ kind: 'restore', progress_fraction: 0.426 }))).toBe(43);
		expect(jobPercent(job({ kind: 'restore', progress_fraction: 1.4 }))).toBe(100);
	});

	it('names every engine kind and state, and refuses to invent labels', () => {
		for (const kind of ['init_repo', 'run_backup', 'check_repo', 'restore', 'restore_files', 'verify']) {
			expect(jobKindLabelKey(kind), kind).toMatch(/^backups\.jobKind\./);
		}
		expect(jobKindLabelKey('future_kind')).toBeNull();
		for (const state of ['pending', 'running', 'succeeded', 'failed'] as const) {
			expect(jobStateLabelKey(state)).toBe(`backups.jobState.${state}`);
		}
	});

	it('retries by starting the same kind again — restore is retried from its panel', () => {
		expect(jobRetryKind('run_backup')).toBe('run');
		expect(jobRetryKind('init_repo')).toBe('init');
		expect(jobRetryKind('check_repo')).toBe('check');
		expect(jobRetryKind('verify')).toBe('verify');
		expect(jobRetryKind('restore')).toBeNull();
		expect(jobRetryKind('restore_files')).toBeNull();
	});

	it('orders active work oldest-first above finished work newest-first', () => {
		const jobs = [
			job({ id: 'done-old', state: 'succeeded', started_at: '2026-12-11T09:00:00Z', finished_at: '2026-12-11T09:05:00Z' }),
			job({ id: 'active-new', state: 'running', started_at: '2026-12-11T10:00:00Z' }),
			job({ id: 'active-old', state: 'pending', started_at: '2026-12-11T09:30:00Z' }),
			job({ id: 'done-new', state: 'failed', started_at: '2026-12-11T11:00:00Z', finished_at: '2026-12-11T11:10:00Z' })
		];
		expect(sortJobs(jobs).map((entry) => entry.id)).toEqual([
			'active-old',
			'active-new',
			'done-new',
			'done-old'
		]);
	});

	it('adopts the oldest ACTIVE restore after a remount, and nothing else', () => {
		// The view's own `restoreJob` dies with the window; the engine job does
		// not. On reopen the panel must find the running restore again.
		const jobs = [
			job({ id: 'backup', kind: 'run_backup', state: 'running' }),
			job({ id: 'restore-new', kind: 'restore', state: 'running', started_at: '2026-12-11T10:00:00Z' }),
			job({ id: 'restore-old', kind: 'restore_files', state: 'pending', started_at: '2026-12-11T09:00:00Z' }),
			job({ id: 'restore-done', kind: 'restore', state: 'succeeded', started_at: '2026-12-11T08:00:00Z', finished_at: '2026-12-11T08:10:00Z' })
		];
		expect(activeRestoreJob(jobs)?.id).toBe('restore-old');
		expect(activeRestoreJob([job({ kind: 'run_backup', state: 'running' })])).toBeNull();
		expect(activeRestoreJob([])).toBeNull();
	});
});

describe('failure diagnosis keeps the engine words', () => {
	it('keeps the raw message byte-for-byte while naming the caused-by line', () => {
		const raw = 'Backup failed\n\nCaused by:\n    connection refused by rest-server';
		const diagnosis = diagnoseFailure(raw);
		expect(diagnosis.raw).toBe(raw);
		expect(diagnosis.summary).toBe('connection refused by rest-server');
		expect(diagnosis.hintKey).toBe('backups.diagnosis.network');
	});

	it('the concrete cause wins over a later mention of the repository', () => {
		// A disk-full error also names the rustic repository; the operator needs
		// "no space", not "repository problem".
		const diagnosis = diagnoseFailure('repository rustic: No space left on device (os error 28)');
		expect(diagnosis.hintKey).toBe('backups.diagnosis.noSpace');
	});

	it('maps the common failure classes and falls back to a generic hint', () => {
		expect(diagnoseFailure('permission denied').hintKey).toBe('backups.diagnosis.permission');
		expect(diagnoseFailure('wrong password').hintKey).toBe('backups.diagnosis.credentials');
		expect(diagnoseFailure('repository not initialized').hintKey).toBe('backups.diagnosis.repository');
		expect(diagnoseFailure('something odd happened').hintKey).toBe('backups.diagnosis.generic');
	});

	it('an empty error is still a diagnosis, not a blank card', () => {
		const diagnosis = diagnoseFailure(null);
		expect(diagnosis.raw).toBe('');
		expect(diagnosis.summary).toBe('');
		expect(diagnosis.hintKey).toBe('backups.diagnosis.generic');
	});

	it('summary extraction picks the last marker detail and keeps sibling lines', () => {
		expect(backupFailureSummary('one\nMessage:\n  outer\nCaused by:\n  inner')).toBe('inner');
		expect(backupFailureSummary('  first line  \nsecond')).toBe('first line');
	});
});

describe('the run-history timeline', () => {
	it('merges the persisted last run and the still-retained job into one row', () => {
		const timeline = historyTimeline(
			[profile({ last_run: run() })],
			[job({ id: 'job-run', state: 'succeeded', finished_at: '2026-12-11T03:00:02Z' })]
		);
		expect(timeline).toHaveLength(1);
		expect(timeline[0].id).toBe(`last:p1:${Date.parse('2026-12-11T03:00:00Z') / 1000}`);
	});

	it('does not merge a second, genuinely different run', () => {
		const timeline = historyTimeline(
			[profile({ last_run: run() })],
			[job({ id: 'job-run', state: 'succeeded', finished_at: '2026-12-11T06:00:00Z' })]
		);
		expect(timeline.map((entry) => entry.id)).toContain('job:job-run');
		expect(timeline).toHaveLength(2);
	});

	it('a matching snapshot id merges even when the clocks disagree', () => {
		const timeline = historyTimeline(
			[profile({ last_run: run() })],
			[
				job({
					id: 'job-run',
					state: 'succeeded',
					finished_at: '2026-12-11T09:00:00Z',
					result: { snapshot_id: 'snap-a' }
				})
			]
		);
		expect(timeline).toHaveLength(1);
	});

	it('persists a run even after the job registry forgot it', () => {
		const timeline = historyTimeline([profile({ last_run: run() })], []);
		expect(timeline).toHaveLength(1);
		expect(timeline[0]).toMatchObject({
			kind: 'run_backup',
			profileId: 'p1',
			profileName: 'Nightly',
			status: 'ok',
			message: 'Backup completed',
			snapshotId: 'snap-a',
			durationSecs: 42,
			retry: null
		});
		expect(timeline[0].at).toBe(Date.parse('2026-12-11T03:00:00Z') / 1000);
	});

	it('a failed run is retryable and says so verbatim', () => {
		const timeline = historyTimeline(
			[profile({ last_run: run({ success: false, message: 'rustic failed: no space left' }) })],
			[]
		);
		expect(timeline[0].status).toBe('failed');
		expect(timeline[0].message).toBe('rustic failed: no space left');
		expect(timeline[0].retry).toBe('run');
	});

	it('adds non-run kinds (verify, check, restore) from the job registry', () => {
		const timeline = historyTimeline(
			[profile()],
			[
				job({ id: 'j-verify', kind: 'verify', state: 'failed', error: 'mismatch', finished_at: '2026-12-11T12:00:00Z' }),
				job({ id: 'j-check', kind: 'check_repo', state: 'succeeded', finished_at: '2026-12-11T11:00:00Z' }),
				job({ id: 'j-restore', kind: 'restore', state: 'failed', error: 'dest busy', finished_at: '2026-12-11T10:00:00Z' })
			]
		);
		expect(timeline.map((entry) => entry.kind)).toEqual(['verify', 'check_repo', 'restore']);
		expect(timeline.map((entry) => entry.retry)).toEqual(['verify', null, null]);
		expect(timeline[0].message).toBe('mismatch');
	});

	it('includes a running job, so an in-flight run is not missing from history', () => {
		const timeline = historyTimeline([], [job({ id: 'running', state: 'running' })]);
		expect(timeline[0].status).toBe('running');
		expect(timeline[0].retry).toBeNull();
	});

	it('sorts newest first and keeps an unknown profile id as its own name', () => {
		const timeline = historyTimeline(
			[profile()],
			[
				job({ id: 'a', profile_id: 'missing', state: 'succeeded', finished_at: '2026-12-11T10:00:00Z' }),
				job({ id: 'b', profile_id: 'p1', state: 'succeeded', finished_at: '2026-12-11T12:00:00Z' })
			]
		);
		expect(timeline.map((entry) => entry.id)).toEqual(['job:b', 'job:a']);
		expect(timeline[1].profileName).toBe('missing');
	});

	it('turns a persisted verification into its own timeline row', () => {
		const timeline = historyTimeline(
			[
				profile({
					last_run: run({
						verification: {
							verified_at: '2026-12-11T04:00:00Z',
							state: 'failed',
							sample: false,
							snapshot_id: 'snap-a',
							files_in_snapshot: 3,
							files_sampled: 3,
							files_compared: 3,
							files_matched: 2,
							files_mismatched: 1,
							bytes_verified: 2048,
							summary: 'one file did not match'
						}
					})
				})
			],
			[]
		);
		const verification = timeline.find((entry) => entry.kind === 'verify');
		expect(verification).toMatchObject({
			status: 'failed',
			message: 'one file did not match',
			snapshotId: 'snap-a',
			retry: 'verify'
		});
	});
});

describe('the restore-point timeline', () => {
	it('joins snapshots to profiles and sorts newest first', () => {
		const points = restorePoints(
			[profile({ id: 'p1', name: 'Nightly' }), profile({ id: 'p2', name: 'Weekly' })],
			{
				p1: [snapshot('a', '2026-12-11T03:00:00Z')],
				p2: [snapshot('b', '2026-12-11T05:00:00Z')]
			}
		);
		expect(points.map((point) => point.id)).toEqual(['p2:b', 'p1:a']);
		expect(points[0]).toMatchObject({ profileName: 'Weekly', snapshotId: 'b', hostname: 'atnas' });
		expect(points[0].snapshot.id).toBe('b');
	});

	it('skips profiles whose repository was never initialised', () => {
		const points = restorePoints(
			[profile({ repo_initialized: false })],
			{ p1: [snapshot('a', '2026-12-11T03:00:00Z')] }
		);
		expect(points).toEqual([]);
	});

	it('an unparseable snapshot time sorts last instead of first', () => {
		const points = restorePoints(
			[profile()],
			{
				p1: [
					snapshot('bad', 'not-a-time'),
					snapshot('good', '2026-12-11T03:00:00Z')
				]
			}
		);
		expect(points.map((point) => point.snapshotId)).toEqual(['good', 'bad']);
		expect(points[1].at).toBe(0);
	});
});

describe('polling is allowed only while active and visible (DESKTOP.md R2 C8)', () => {
	it('truth table for the window/tab gate', () => {
		expect(backupPollingAllowed(true, false)).toBe(true);
		expect(backupPollingAllowed(true, true)).toBe(false);
		expect(backupPollingAllowed(false, false)).toBe(false);
		expect(backupPollingAllowed(false, true)).toBe(false);
	});

	it('no active job means no timer, even in the foreground', () => {
		expect(shouldPollJobs(true, false, false)).toBe(false);
		expect(shouldPollJobs(true, false, true)).toBe(true);
		expect(shouldPollJobs(true, true, true)).toBe(false);
		expect(shouldPollJobs(false, false, true)).toBe(false);
	});
});

describe('restore retry reuses the exact original request', () => {
	it('builds the selective REST shape and clears a trailing slash', () => {
		const request = selectiveRestoreRequest('p1', 'snap', ['data/a.txt', 'photos'], '/fs/first/restored/', false);
		expect(restoreRequestPayload(request)).toEqual({
			profile_id: 'p1',
			snapshot: 'snap',
			paths: ['data/a.txt', 'photos'],
			destination: '/fs/first/restored',
			overwrite: false
		});
	});

	it('builds the whole-snapshot shape', () => {
		const request = wholeRestoreRequest('p1', 'snap', '/fs/first/restored', true);
		expect(restoreRequestPayload(request)).toEqual({
			id: 'p1',
			snapshot_id: 'snap',
			dest: '/fs/first/restored',
			allow_overwrite: true
		});
	});

	it('a retry payload is a fresh copy — later UI edits cannot mutate it', () => {
		const request = selectiveRestoreRequest('p1', 'snap', ['a'], '/fs/first/x', false);
		const payload = restoreRequestPayload(request) as { paths: string[] };
		payload.paths.push('b');
		expect(request.paths).toEqual(['a']);
	});
});
