import { describe, expect, it } from 'vitest';
import {
	breadcrumbTrail,
	childPath,
	entryDetail,
	flattenEntries,
	isRestoreActive,
	isSnapshotName,
	leafName,
	normalizePath,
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
	type SnapshotEntry,
	type SnapshotListing,
	type SnapshotRestoreJob
} from './snapshot-files';

const entry = (name: string, is_dir = false, size = 0): SnapshotEntry => ({
	name,
	is_dir,
	size,
	modified: 0
});

function listing(overrides: Partial<SnapshotListing> = {}): SnapshotListing {
	return {
		filesystem: 'tank',
		snapshot: 'daily',
		subvolume: 'docs',
		path: '',
		snapshot_label: 'docs@daily',
		breadcrumbs: [],
		entries: [],
		truncated: false,
		...overrides
	};
}

describe('snapshot tree flattening', () => {
	it('puts directories first, then sorts case-insensitively', () => {
		const rows = flattenEntries(
			[entry('beta.txt', false, 3), entry('Zeta', true), entry('Alpha.txt', false, 1), entry('alpha', true)],
			''
		);
		expect(rows.map((row) => row.name)).toEqual(['alpha', 'Zeta', 'Alpha.txt', 'beta.txt']);
	});

	it('carries each row\u2019s path so a click never rebuilds it', () => {
		const rows = flattenEntries([entry('img.jpg', false, 9)], 'photos/2026');
		expect(rows[0].path).toBe('photos/2026/img.jpg');
		expect(rows[0].size).toBe(9);
	});

	it('joins child paths without doubled or leading separators', () => {
		expect(childPath('', 'photos')).toBe('photos');
		expect(childPath('photos', '2026')).toBe('photos/2026');
		expect(childPath('/photos/', '2026')).toBe('photos/2026');
		expect(normalizePath('/photos/2026/')).toBe('photos/2026');
	});

	it('walks up exactly one level, stopping at the snapshot root', () => {
		expect(parentPath('photos/2026')).toBe('photos');
		expect(parentPath('photos')).toBe('');
		expect(parentPath('')).toBe('');
		expect(leafName('photos/2026/img.jpg')).toBe('img.jpg');
		expect(leafName('')).toBe('');
	});

	it('describes a row with its size and date, never with a fabricated 1970', () => {
		const bytes = (value: number) => `${value}B`;
		const date = (seconds: number) => `d${seconds}`;
		// A file: size then date.
		expect(entryDetail({ is_dir: false, size: 2048, modified: 1700000000 }, bytes, date)).toBe(
			'2048B \u00b7 d1700000000'
		);
		// A directory: its size is always 0, so only the date is meaningful.
		expect(entryDetail({ is_dir: true, size: 0, modified: 1700000000 }, bytes, date)).toBe(
			'd1700000000'
		);
		// `modified: 0` means the engine could not read it, not the epoch.
		expect(entryDetail({ is_dir: false, size: 7, modified: 0 }, bytes, date)).toBe('7B');
		expect(entryDetail({ is_dir: true, size: 0, modified: 0 }, bytes, date)).toBe('');
	});
});

describe('snapshot breadcrumbs', () => {
	it('starts at the snapshot and ends at the directory, mirroring the engine', () => {
		expect(breadcrumbTrail('docs@daily', 'photos/2026')).toEqual([
			{ name: 'docs@daily', path: '' },
			{ name: 'photos', path: 'photos' },
			{ name: '2026', path: 'photos/2026' }
		]);
	});

	it('has exactly one crumb at the snapshot root', () => {
		expect(breadcrumbTrail('docs@daily', '')).toEqual([{ name: 'docs@daily', path: '' }]);
	});

	it('prefers the engine\u2019s own trail and falls back to building one', () => {
		const sent = [{ name: 'docs@daily', path: '' }, { name: 'photos', path: 'photos' }];
		expect(trailForListing(listing({ path: 'photos', breadcrumbs: sent }))).toEqual(sent);
		expect(trailForListing(listing({ path: 'photos' }))).toEqual([
			{ name: 'docs@daily', path: '' },
			{ name: 'photos', path: 'photos' }
		]);
	});

	it('derives the snapshot label when the engine sends none', () => {
		expect(snapshotLabel({ snapshot: 'daily', subvolume: 'docs' })).toBe('docs@daily');
		expect(snapshotLabel({ snapshot: 'daily', snapshot_label: 'web@daily' })).toBe('web@daily');
		expect(snapshotLabel({ snapshot: 'daily' })).toBe('daily');
	});
});

describe('restore destination', () => {
	it('joins the picked folder with the source file name', () => {
		expect(restoreDestination('/fs/tank/restored', 'photos/2026/img.jpg')).toBe(
			'/fs/tank/restored/img.jpg'
		);
		// A trailing slash on the picker's answer must not double up.
		expect(restoreDestination('/fs/tank/restored/', 'notes.txt')).toBe(
			'/fs/tank/restored/notes.txt'
		);
	});

	it('has no destination before a folder is picked', () => {
		expect(restoreDestination('', 'notes.txt')).toBe('');
		expect(restoreDestination('/fs/tank', '')).toBe('');
	});
});

describe('snapshot name guard', () => {
	it('mirrors the engine\u2019s rejections', () => {
		for (const name of ['..', '.', '../etc', 'a/b', 'a\\b', 'x@y', '', 'a\nb']) {
			expect(isSnapshotName(name), name).toBe(false);
		}
		for (const name of ['daily-2026-12-10', '.before', 'before-upgrade', 'a']) {
			expect(isSnapshotName(name), name).toBe(true);
		}
		expect(isSnapshotName('a'.repeat(200))).toBe(true);
		expect(isSnapshotName('a'.repeat(201))).toBe(false);
	});
});

describe('restore job state', () => {
	const job = (overrides: Partial<SnapshotRestoreJob> = {}): SnapshotRestoreJob => ({
		id: 'job-1',
		kind: 'snapshot.restore',
		filesystem: 'tank',
		target: '/fs/tank/restored/img.jpg',
		state: 'running',
		started_at: 100,
		finished_at: null,
		error: null,
		cancel_requested: false,
		progress: null,
		...overrides
	});

	it('polls only while a restore is running', () => {
		expect(isRestoreActive(job())).toBe(true);
		expect(shouldKeepPolling([job(), job({ id: 'job-2', state: 'succeeded' })])).toBe(true);
		expect(shouldKeepPolling([job({ state: 'succeeded' })])).toBe(false);
		expect(shouldKeepPolling([])).toBe(false);
	});

	it('maps every engine state to its own catalog key, not to English copy', () => {
		expect(restoreStateLabelKey('running')).toBe('snapshots.state.running');
		expect(restoreStateLabelKey('succeeded')).toBe('snapshots.state.succeeded');
		expect(restoreStateLabelKey('refused')).toBe('snapshots.state.refused');
		expect(restoreStateLabelKey('failed')).toBe('snapshots.state.failed');
		expect(restoreStateLabelKey('cancelled')).toBe('snapshots.state.cancelled');
	});

	it('keeps a cancelled restore quiet and a failure loud', () => {
		expect(restoreBadgeVariant('failed')).toBe('destructive');
		expect(restoreBadgeVariant('refused')).toBe('destructive');
		expect(restoreBadgeVariant('cancelled')).toBe('outline');
		expect(restoreBadgeVariant('succeeded')).toBe('secondary');
	});

	it('reports no percentage when the total is unknown', () => {
		expect(restorePercent(job({ progress: null }))).toBeNull();
		expect(
			restorePercent(job({ progress: { bytes_done: 5, bytes_total: 0, current: '', errors: [], error_count: 0 } }))
		).toBeNull();
		expect(
			restorePercent(job({ progress: { bytes_done: 512, bytes_total: 1024, current: '', errors: [], error_count: 0 } }))
		).toBe(50);
	});

	it('formats progress through the translator, never with English copy', () => {
		const calls: { key: string; params?: Record<string, string | number> }[] = [];
		const t = (key: string, params?: Record<string, string | number>) => {
			calls.push(params ? { key, params } : { key });
			return key;
		};
		const bytes = (value: number) => `${value}B`;
		const known = job({
			progress: { bytes_done: 512, bytes_total: 1024, current: '', errors: [], error_count: 0 }
		});
		expect(restoreProgressText(known, t, bytes)).toBe('snapshots.progressKnown');
		expect(calls[0].params).toEqual({ done: '512B', total: '1024B', percent: 50 });

		const unknown = job({
			progress: { bytes_done: 32, bytes_total: 0, current: '', errors: [], error_count: 0 }
		});
		expect(restoreProgressText(unknown, t, bytes)).toBe('snapshots.progressUnknown');
		expect(calls[1].params).toEqual({ done: '32B' });
	});

	it('shows the newest restore first', () => {
		const sorted = sortedRestores([
			job({ id: 'a', started_at: 100 }),
			job({ id: 'b', started_at: 300 }),
			job({ id: 'c', started_at: 200 })
		]);
		expect(sorted.map((item) => item.id)).toEqual(['b', 'c', 'a']);
	});
});
