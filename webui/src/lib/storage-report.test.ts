import { describe, expect, it } from 'vitest';
import {
	ACTIVE_POLL_MS,
	ancestors,
	boundsText,
	breakdown,
	containingDirectoryHref,
	DEFAULT_DEPTH,
	DEPTH_CHOICES,
	directoryHref,
	findNode,
	hardlinkNotice,
	partialNotice,
	progressText,
	ratioOf,
	shouldKeepPolling,
	sizeText,
	stoppedReasonKey,
	summaryText,
	type ScanBounds,
	type ScanStatus,
	type StorageNode,
	type Translator
} from './storage-report';

/**
 * A translator that renders its key and parameters instead of English, so every
 * assertion is about *which* sentence and *which* numbers, never about copy.
 */
const t: Translator = (key, params) => {
	if (!params) return key;
	const rendered = Object.entries(params)
		.map(([name, value]) => `${name}=${value}`)
		.join(',');
	return `${key}(${rendered})`;
};

const bytes = (value: number) => sizeText(value);
const seconds = (value: number) => `${value}s`;
const numbers = (value: number) => value.toLocaleString('en-US');

function node(
	path: string,
	bytesInNode: number,
	children: StorageNode[] = [],
	extra: Partial<StorageNode> = {}
): StorageNode {
	return {
		name: path.split('/').pop() ?? path,
		path,
		bytes: bytesInNode,
		files: 0,
		subdirs: children.length,
		truncated: false,
		children,
		...extra
	};
}

function bounds(overrides: Partial<ScanBounds> = {}): ScanBounds {
	return {
		max_depth: 4,
		max_entries: 1_000_000,
		max_duration_ms: 120_000,
		max_report_nodes: 5_000,
		largest: 100,
		...overrides
	};
}

function status(overrides: Partial<ScanStatus> = {}): ScanStatus {
	return {
		job_id: 'job-1',
		filesystem: 'tank',
		path: 'tank',
		state: 'running',
		running: true,
		entries: 0,
		bytes: 0,
		elapsed_ms: 0,
		error: null,
		errors: [],
		report: null,
		...overrides
	};
}

describe('storage analyzer: sizes', () => {
	it('formats a byte count with the one byte formatter the UI already uses', () => {
		expect(sizeText(0)).toBe('0 B');
		expect(sizeText(1024)).toBe('1.0 KiB');
		expect(sizeText(1536)).toBe('1.5 KiB');
		expect(sizeText(1024 * 1024 * 1024)).toBe('1.0 GiB');
		// A missing or nonsensical reading must render as zero, never as NaN.
		expect(sizeText(Number.NaN)).toBe('0 B');
		expect(sizeText(-1536)).toBe('-1.5 KiB');
	});

	it('never divides by a zero or missing total', () => {
		expect(ratioOf(5, 10)).toBe(0.5);
		expect(ratioOf(0, 10)).toBe(0);
		expect(ratioOf(10, 0)).toBe(0);
		expect(ratioOf(Number.NaN, 10)).toBe(0);
		expect(ratioOf(20, 10)).toBe(1);
		expect(ratioOf(-5, 10)).toBe(0);
	});
});

describe('storage analyzer: proportional breakdown', () => {
	it('a single folder is one full-width row', () => {
		const rows = breakdown(node('tank', 100, [node('tank/media', 100)]));
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			kind: 'dir',
			name: 'media',
			path: 'tank/media',
			bytes: 100,
			share: 1,
			relative: 1,
			color: 1,
			count: 1,
			truncated: false
		});
	});

	it('a zero-byte folder and a zero-byte parent yield zero, not NaN', () => {
		const rows = breakdown(
			node('tank', 0, [node('tank/a', 0), node('tank/b', 0)])
		);
		expect(rows).toHaveLength(2);
		for (const row of rows) {
			expect(row.share).toBe(0);
			expect(row.relative).toBe(0);
			expect(Number.isFinite(row.share)).toBe(true);
			expect(Number.isFinite(row.relative)).toBe(true);
		}
	});

	it('orders by size, breaks ties by name, and makes the biggest row full width', () => {
		const rows = breakdown(
			node('tank', 60, [
				node('tank/small', 10),
				node('tank/big', 40),
				node('tank/tie-b', 10),
				node('tank/tie-a', 10)
			])
		);
		expect(rows.map((row) => row.name)).toEqual(['big', 'small', 'tie-a', 'tie-b']);
		// The largest sibling is the reference for every bar's width.
		expect(rows[0].relative).toBe(1);
		expect(rows[1].relative).toBeCloseTo(0.25, 10);
		expect(rows[0].share).toBeCloseTo(40 / 60, 10);
		// 40 % 5 + 1 keeps the theme's five chart colours cycling.
		expect(rows.map((row) => row.color)).toEqual([1, 2, 3, 4]);
	});

	it('sums the tail into one aggregate row instead of dropping it', () => {
		const children = Array.from({ length: 10 }, (_, index) =>
			node(`tank/d${index}`, (index + 1) * 10)
		);
		const total = children.reduce((sum, child) => sum + child.bytes, 0);
		const rows = breakdown(node('tank', total, children), 3);
		expect(rows).toHaveLength(4);
		expect(rows.slice(0, 3).every((row) => row.kind === 'dir')).toBe(true);
		const other = rows[3];
		expect(other.kind).toBe('other');
		expect(other.count).toBe(7);
		expect(other.color).toBe(0);
		// The aggregate really is the sum of the seven folders past the cut.
		const expected = [...children]
			.sort((left, right) => right.bytes - left.bytes)
			.slice(3)
			.reduce((sum, child) => sum + child.bytes, 0);
		expect(other.bytes).toBe(expected);
		// Every row's share is a real fraction of the folder's total.
		const summed = rows.reduce((sum, row) => sum + row.share, 0);
		expect(summed).toBeCloseTo(1, 10);
	});

	it('a limit of zero reports only the aggregate, and no children is no rows', () => {
		const rows = breakdown(node('tank', 30, [node('tank/a', 10), node('tank/b', 20)]), 0);
		expect(rows).toHaveLength(1);
		expect(rows[0].kind).toBe('other');
		expect(rows[0].bytes).toBe(30);
		expect(rows[0].count).toBe(2);
		expect(breakdown(node('tank', 0))).toEqual([]);
	});

	it('keeps a truncated folder visible as a row rather than hiding it', () => {
		const cut = node('tank/cut', 5, [], { truncated: true });
		const rows = breakdown(node('tank', 10, [cut, node('tank/rest', 5)]));
		expect(rows.map((row) => row.path)).toContain('tank/cut');
		expect(rows.find((row) => row.path === 'tank/cut')?.truncated).toBe(true);
		// A folder that was walked to the bottom is not marked.
		expect(rows.find((row) => row.path === 'tank/rest')?.truncated).toBe(false);
	});
});

describe('storage analyzer: tree navigation', () => {
	const reportRoot = node('tank', 100, [
		node('tank/media', 60, [node('tank/media/2026', 40)]),
		node('tank/backup', 40)
	]);

	it('finds a folder by its path, wherever it sits', () => {
		expect(findNode(reportRoot, 'tank')?.bytes).toBe(100);
		expect(findNode(reportRoot, 'tank/media/2026')?.bytes).toBe(40);
		// The report is depth-bounded, so a path below the cut is simply absent.
		expect(findNode(reportRoot, 'tank/media/2026/a.mkv')).toBeNull();
		expect(findNode(reportRoot, 'tank/nope')).toBeNull();
	});

	it('builds the breadcrumb from the root down to the selected folder', () => {
		expect(ancestors(reportRoot, 'tank/media/2026').map((item) => item.path)).toEqual([
			'tank',
			'tank/media',
			'tank/media/2026'
		]);
		expect(ancestors(reportRoot, 'tank').map((item) => item.path)).toEqual(['tank']);
		expect(ancestors(reportRoot, 'tank/missing')).toEqual([]);
	});
});

describe('storage analyzer: honest reporting', () => {
	const complete = { complete: true, stopped: '', unreadable: 0 };
	const depthCut = { complete: false, stopped: 'depth', unreadable: 0 };
	const unreadable = { complete: false, stopped: '', unreadable: 3 };

	it('names the bound that stopped the walk', () => {
		expect(stoppedReasonKey('depth')).toBe('storage.stopped.depth');
		expect(stoppedReasonKey('entries')).toBe('storage.stopped.entries');
		expect(stoppedReasonKey('time')).toBe('storage.stopped.time');
		expect(stoppedReasonKey('report')).toBe('storage.stopped.report');
		expect(stoppedReasonKey('')).toBe('storage.stopped.unknown');
		expect(stoppedReasonKey('something-new')).toBe('storage.stopped.unknown');
	});

	it('says nothing for a complete answer and why otherwise', () => {
		expect(partialNotice(complete, t)).toBeNull();
		expect(partialNotice(depthCut, t)).toBe(
			'storage.stoppedEarly(reason=storage.stopped.depth)'
		);
		expect(partialNotice(unreadable, t)).toBe('storage.unreadable(count=3)');
		// Neither a bound nor an unreadable folder, but still not complete: say so
		// rather than claim the totals are exact.
		expect(partialNotice({ complete: false, stopped: '', unreadable: 0 }, t)).toBe(
			'storage.incomplete'
		);
	});

	it('explains the hardlink accounting, and admits the upper-bound case', () => {
		const base = { hardlink_dedup: true, duplicate_hardlink_bytes: 0, duplicate_hardlink_names: 0 };
		expect(hardlinkNotice(base, t, bytes)).toBeNull();
		expect(
			hardlinkNotice(
				{ ...base, duplicate_hardlink_bytes: 1536, duplicate_hardlink_names: 2 },
				t,
				bytes
			)
		).toBe('storage.hardlinks(bytes=1.5 KiB,count=2)');
		expect(hardlinkNotice({ ...base, hardlink_dedup: false }, t, bytes)).toBe(
			'storage.hardlinksUnavailable'
		);
	});

	it('renders progress, the summary and the applied bounds with their numbers', () => {
		expect(
			progressText({ entries: 4096, bytes: 1536, elapsed_ms: 2500 }, t, bytes, seconds, numbers)
		).toBe('storage.progressText(entries=4,096,bytes=1.5 KiB,elapsed=3s)');
		expect(
			summaryText({ bytes: 1536, files: 7, dirs: 2, elapsed_ms: 900 }, t, bytes, seconds, numbers)
		).toBe('storage.summary(bytes=1.5 KiB,files=7,dirs=2,elapsed=1s)');
		expect(
			boundsText(
				bounds({ max_depth: 4, max_entries: 1000, max_duration_ms: 90_000 }),
				t,
				numbers
			)
		).toBe('storage.bounds(depth=4,entries=1,000,seconds=90,nodes=5,000)');
	});
});

describe('storage analyzer: polling', () => {
	it('polls only while the scan runs', () => {
		expect(shouldKeepPolling(null)).toBe(false);
		expect(shouldKeepPolling(status())).toBe(true);
		expect(shouldKeepPolling(status({ running: false, state: 'succeeded' }))).toBe(false);
		expect(ACTIVE_POLL_MS).toBeGreaterThan(0);
	});

	it('offers the depth choices the engine accepts, default first-class', () => {
		expect(DEPTH_CHOICES).toContain(DEFAULT_DEPTH);
		expect(Math.min(...DEPTH_CHOICES)).toBeGreaterThanOrEqual(1);
		expect(Math.max(...DEPTH_CHOICES)).toBeLessThanOrEqual(8);
	});
});

describe('storage analyzer: deep links into the Files page', () => {
	it('links a folder to /files?path=, encoded the way the Files page decodes', () => {
		expect(directoryHref('tank/media')).toBe('/files?path=tank%2Fmedia');
		expect(directoryHref('tank')).toBe('/files?path=tank');
		// A leading /fs is the picker's form; strip it and keep one URL shape.
		expect(directoryHref('/fs/tank/media')).toBe('/files?path=tank%2Fmedia');
		expect(directoryHref('tank/media/')).toBe('/files?path=tank%2Fmedia');
		// The /fs root itself has no folder to open.
		expect(directoryHref('')).toBe('/files');
		expect(directoryHref('/fs')).toBe('/files');
	});

	it('links a file to its containing folder', () => {
		expect(containingDirectoryHref('tank/media/film.mkv')).toBe('/files?path=tank%2Fmedia');
		expect(containingDirectoryHref('tank/a.txt')).toBe('/files?path=tank');
		// A file directly below /fs has no folder of its own.
		expect(containingDirectoryHref('a.txt')).toBe('/files');
		expect(containingDirectoryHref('/fs/tank/media/deep/film.mkv')).toBe(
			'/files?path=tank%2Fmedia%2Fdeep'
		);
	});

	it('round-trips through the query-string decoder the Files page uses', () => {
		const href = directoryHref('tank/media/2026');
		const encoded = href.slice('/files?path='.length);
		expect(new URLSearchParams(`path=${encoded}`).get('path')).toBe('tank/media/2026');
	});
});
