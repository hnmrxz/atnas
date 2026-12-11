import { describe, expect, it } from 'vitest';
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
	type BackupListing,
	type BackupRestoreItemState
} from './backup-restore';

function listing(overrides: Partial<BackupListing> = {}): BackupListing {
	return {
		profile_id: 'p',
		snapshot: 'abcdef0123456789',
		snapshot_label: 'snapshot abcdef01 (2026-12-10T03:00:00+08:00)',
		snapshot_time: '2026-12-10T03:00:00+08:00',
		path: '',
		breadcrumbs: [{ name: 'snapshot abcdef01 (2026-12-10T03:00:00+08:00)', path: '' }],
		entries: [],
		truncated: false,
		...overrides
	};
}

const FILES = [
	{ name: 'beta.txt', is_dir: false, size: 10, modified: 0 },
	{ name: 'Zeta', is_dir: true, size: 0, modified: 0 },
	{ name: 'Alpha.txt', is_dir: false, size: 20, modified: 0 },
	{ name: 'alpha', is_dir: true, size: 0, modified: 0 }
];

describe('the snapshot tree', () => {
	it('flattens one level with directories first and each row carrying its path', () => {
		const rows = browseRows(FILES, 'appdata');
		expect(rows.map((row) => row.name)).toEqual(['alpha', 'Zeta', 'Alpha.txt', 'beta.txt']);
		expect(rows.map((row) => row.path)).toEqual([
			'appdata/alpha',
			'appdata/Zeta',
			'appdata/Alpha.txt',
			'appdata/beta.txt'
		]);
		// The root has no leading separator.
		const atRoot = browseRows(FILES, '');
		expect(atRoot[0].path).toBe('alpha');
	});

	it('prefers the engine breadcrumb trail and falls back to the tested one', () => {
		const withEngine = listing({
			path: 'appdata/2026',
			breadcrumbs: [
				{ name: 'snapshot abc', path: '' },
				{ name: 'appdata', path: 'appdata' },
				{ name: '2026', path: 'appdata/2026' }
			]
		});
		expect(browseTrail(withEngine).map((crumb) => crumb.path)).toEqual([
			'',
			'appdata',
			'appdata/2026'
		]);

		const withoutEngine = listing({ path: 'appdata/2026', breadcrumbs: [] });
		const trail = browseTrail(withoutEngine);
		expect(trail[0].path).toBe('');
		expect(trail.map((crumb) => crumb.name)).toEqual([
			browseLabel(withoutEngine),
			'appdata',
			'2026'
		]);
		// The root is exactly one crumb, whose path is the empty string.
		expect(browseTrail(listing({ breadcrumbs: [] }))).toHaveLength(1);
	});

	it('walks up one level and stops at the root', () => {
		expect(browseUp({ path: 'appdata/2026' })).toBe('appdata');
		expect(browseUp({ path: 'appdata' })).toBe('');
		expect(browseUp({ path: '' })).toBe('');
		// A label falls back to an id prefix when the engine sent none.
		expect(browseLabel({ snapshot: 'abcdef0123456789', snapshot_label: '' })).toBe(
			'snapshot abcdef01'
		);
	});

	it('shows a size for files and no fabricated date for an unreadable mtime', () => {
		const bytes = (value: number) => `${value}B`;
		const date = (seconds: number) => `t${seconds}`;
		expect(
			browseRowDetail({ is_dir: false, size: 20, modified: 0 }, bytes, date)
		).toBe('20B');
		expect(
			browseRowDetail({ is_dir: false, size: 20, modified: 5 }, bytes, date)
		).toBe('20B \u00b7 t5');
		expect(browseRowDetail({ is_dir: true, size: 0, modified: 5 }, bytes, date)).toBe('t5');
	});
});

describe('the selection set', () => {
	it('adds, removes, de-duplicates and normalizes', () => {
		let selected: string[] = [];
		selected = toggleSelection(selected, 'appdata/notes.txt');
		expect(selected).toEqual(['appdata/notes.txt']);
		expect(isSelected(selected, '/appdata/notes.txt')).toBe(true);

		// Same path twice does not duplicate, it removes.
		selected = toggleSelection(selected, 'appdata/notes.txt');
		expect(selected).toEqual([]);

		selected = toggleSelection(selected, '/appdata/notes.txt/');
		expect(selected).toEqual(['appdata/notes.txt']);
		expect(selectionCount(selected)).toBe(1);

		selected = toggleSelection(selected, 'photos');
		expect(selected).toEqual(['appdata/notes.txt', 'photos']);
		selected = toggleSelection(selected, '');
		expect(selected).toEqual(['appdata/notes.txt', 'photos']);
	});
});

describe('the destination mirror', () => {
	const filesystems = [
		{ name: 'tank', mounted: true },
		{ name: 'cold', mounted: false }
	];

	it('accepts a folder inside a mounted filesystem', () => {
		expect(destinationProblem('/fs/tank/restored', filesystems)).toBeNull();
		expect(destinationProblem('/fs/tank/appdata/2026/', filesystems)).toBeNull();
	});

	it('refuses what the engine refuses', () => {
		expect(destinationProblem('', filesystems)).toBe('backups.restoreDestinationRequired');
		expect(destinationProblem('tank/media', filesystems)).toBe(
			'backups.restoreDestinationAbsolute'
		);
		expect(destinationProblem('/etc/passwd', filesystems)).toBe(
			'backups.restoreDestinationAbsolute'
		);
		expect(destinationProblem('/fs', filesystems)).toBe('backups.restoreDestinationRoot');
		expect(destinationProblem('/fs/tank', filesystems)).toBe('backups.restoreDestinationRoot');
		expect(destinationProblem('/fs/tank/../etc', filesystems)).toBe(
			'backups.restoreDestinationComponents'
		);
		expect(destinationProblem('/fs/tank/./restored', filesystems)).toBe(
			'backups.restoreDestinationComponents'
		);
		expect(destinationProblem('/fs/cold/restored', filesystems)).toBe(
			'backups.restoreDestinationFilesystem'
		);
		expect(destinationProblem('/fs/other/restored', filesystems)).toBe(
			'backups.restoreDestinationFilesystem'
		);
	});
});

describe('restore targets', () => {
	it('puts every selected path under its own name in the destination', () => {
		const targets = restoreTargets('/fs/tank/restored', [
			'appdata/notes.txt',
			'other/nested'
		]);
		expect(targets).toEqual([
			{
				path: 'appdata/notes.txt',
				leaf: 'notes.txt',
				destination: '/fs/tank/restored/notes.txt',
				collision: null
			},
			{
				path: 'other/nested',
				leaf: 'nested',
				destination: '/fs/tank/restored/nested',
				collision: null
			}
		]);
	});

	it('flags a second selection that would take the same destination name', () => {
		const targets = restoreTargets('/fs/tank/restored', [
			'appdata/notes.txt',
			'other/notes.txt'
		]);
		expect(targets[0].collision).toBeNull();
		expect(targets[1].collision).toBe('appdata/notes.txt');
		expect(selectionCollides(['appdata/notes.txt', 'other/notes.txt'])).toBe(true);
		expect(selectionCollides(['appdata/notes.txt', 'other/second.txt'])).toBe(false);
		// No destination means nothing is planned.
		expect(restoreTargets('', ['a/b.txt'])[0].destination).toBe('');
	});
});

describe('report and job presentation', () => {
	it('maps every item verdict to a label key and a badge variant', () => {
		const states: BackupRestoreItemState[] = ['restored', 'partial', 'skipped', 'failed'];
		for (const state of states) {
			expect(restoreItemLabelKey(state)).toBe(`backups.restoreItem.${state}`);
			expect(restoreItemBadgeVariant(state)).toBeTruthy();
		}
		expect(restoreItemBadgeVariant('failed')).toBe('destructive');
		expect(restoreItemBadgeVariant('skipped')).toBe('outline');
		expect(restoreStateLabelKey('running')).toBe('backups.restoreState.running');
	});

	it('polls only while the job is still moving', () => {
		expect(isRestoreActive({ state: 'pending' })).toBe(true);
		expect(isRestoreActive({ state: 'running' })).toBe(true);
		expect(isRestoreActive({ state: 'succeeded' })).toBe(false);
		expect(isRestoreActive({ state: 'failed' })).toBe(false);
		expect(RESTORE_POLL_MS).toBe(1000);
		expect(restorePercent({ progress_fraction: 0.25 })).toBe(25);
		expect(restorePercent({ progress_fraction: null })).toBe(0);
		expect(restorePercent({ progress_fraction: 3 })).toBe(100);
	});

	it('deep-links the destination into the Files page', () => {
		expect(filesLink('/fs/tank/restored')).toBe('/files?path=tank%2Frestored');
		expect(filesLink('/fs/tank/restored 2026')).toBe('/files?path=tank%2Frestored%202026');
	});
});
