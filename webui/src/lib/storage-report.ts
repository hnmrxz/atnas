/**
 * Storage Analyzer view model — everything `/storage` decides without a DOM.
 *
 * The engine (`engine/atnas-engine/src/router/storage_report.rs`) owns the walk,
 * the bounds and the honesty flags; this module owns the arithmetic the page
 * draws: the proportional breakdown of a folder, the progress sentence, the
 * "this answer is partial" notice and the deep links into `/files`.
 *
 * It lives here rather than in the page for the reason `files-view.ts`,
 * `downloads.ts` and `operation-announcements.ts` do: this environment cannot
 * mount a Svelte component but it can prove the proportion maths, where the bugs
 * are — a single folder, a folder of zero bytes and a total of zero are exactly
 * the cases that produce `NaN%` bars and invisible segments.
 *
 * No user-facing English lives here: every sentence is a catalog key, and the
 * formatters take the translator and the byte/duration formatters in, so a test
 * asserts the key and the parameters instead of the copy.
 */

import { formatBytes } from './format';

/** How often `status` is polled while a scan runs. */
export const ACTIVE_POLL_MS = 2000;

/** Depth the page asks for unless the operator picks another one. */
export const DEFAULT_DEPTH = 4;

/** Depth choices offered by the page. The engine clamps to 1..=8. */
export const DEPTH_CHOICES: readonly number[] = [2, 3, 4, 5, 6, 8];

export type Translator = (key: string, params?: Record<string, string | number>) => string;

// ── Engine payloads (as `storage_report.*` serializes them) ─────────

/** One directory of the report. */
export interface StorageNode {
	name: string;
	/** `/fs`-relative, e.g. `tank/media`. */
	path: string;
	/** Sum of `st_size` below this directory, each hardlinked inode once. */
	bytes: number;
	files: number;
	subdirs: number;
	/** Something below was not scanned, so `bytes` is a lower bound. */
	truncated: boolean;
	children: StorageNode[];
}

export interface StorageFile {
	path: string;
	name: string;
	size: number;
	/** Unix seconds; 0 when unknown. */
	modified: number;
}

/** The bounds a report was produced under, echoed by the engine. */
export interface ScanBounds {
	max_depth: number;
	max_entries: number;
	max_duration_ms: number;
	max_report_nodes: number;
	largest: number;
}

export interface StorageReport {
	root: StorageNode;
	largest_files: StorageFile[];
	entries: number;
	files: number;
	dirs: number;
	bytes: number;
	elapsed_ms: number;
	/** `''`, `depth`, `entries`, `time` or `report`. */
	stopped: string;
	complete: boolean;
	hardlink_dedup: boolean;
	duplicate_hardlink_bytes: number;
	duplicate_hardlink_names: number;
	unreadable: number;
	bounds: ScanBounds;
}

export interface ScanStatus {
	job_id: string;
	filesystem: string;
	/** The scan root, `/fs`-relative. */
	path: string;
	state: string;
	running: boolean;
	entries: number;
	bytes: number;
	elapsed_ms: number;
	error: string | null;
	errors: string[];
	report: StorageReport | null;
}

/**
 * What `storage_report.largest` answers with.
 *
 * The page uses it once, on mount and on a filesystem switch, to find the most
 * recent scan of that filesystem — including one still running in another tab —
 * so a reload resumes the progress instead of claiming nothing has been scanned.
 */
export interface LargestFiles {
	filesystem: string;
	/** The scan these rows came from; `null` when none has run. */
	job_id: string | null;
	running: boolean;
	files: StorageFile[];
	entries: number;
	complete: boolean;
	stopped: string;
	/** Unix seconds the scan finished; 0 while it runs. */
	scanned_at: number;
	/** One sentence for the empty case; empty when there are rows. */
	note: string;
}

// ── Sizes ──────────────────────────────────────────────────────────

/**
 * A byte count as the page shows it.
 *
 * `formatBytes` is the repository's one byte formatter (binary units, Latin
 * symbols, locale-aware decimal separator); this wrapper exists so the page
 * imports sizes from one place and a test can pin the exact strings the table
 * and the bars render.
 */
export function sizeText(bytes: number): string {
	return formatBytes(bytes);
}

/** `n` as a fraction of `total`, clamped to 0..1 and 0 for a zero total. */
export function ratioOf(part: number, total: number): number {
	if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return 0;
	return Math.max(0, Math.min(1, part / total));
}

// ── Breakdown ──────────────────────────────────────────────────────

/** One row of the proportional breakdown, and one segment of the share bar. */
export interface BreakdownRow {
	/** `dir` is a real folder of the report; `other` aggregates the tail. */
	kind: 'dir' | 'other';
	/** Folder path for a `dir` row, `''` for the aggregate. */
	path: string;
	name: string;
	bytes: number;
	/** This row's share of the parent folder's total, 0..1. */
	share: number;
	/** This row's share of the largest sibling, 0..1 — the bar's width. */
	relative: number;
	/** 1..5 for a `dir` row (the theme's `bg-chart-N`), 0 for the aggregate. */
	color: number;
	/** How many folders the aggregate stands for; 1 for a `dir` row. */
	count: number;
	/** The folder was not walked to the bottom, so its size is a lower bound. */
	truncated: boolean;
}

/**
 * The child folders of `node`, largest first, as proportional rows.
 *
 * `limit` is how many folders the page can name legibly; everything past it is
 * summed into one `other` row rather than dropped, so the bar still adds up to
 * the folder. Ties are broken by name so the order is stable across reloads.
 *
 * Zero-byte folders are kept — they are real, they just draw a zero-width bar —
 * and a folder whose total is zero yields `share`/`relative` of 0 instead of
 * `NaN`, which is what a bar would otherwise be styled with.
 */
export function breakdown(
	node: Pick<StorageNode, 'bytes' | 'children'>,
	limit = 8
): BreakdownRow[] {
	const children = [...node.children].sort(
		(left, right) => right.bytes - left.bytes || left.name.localeCompare(right.name)
	);
	const keep = Math.max(0, Math.floor(limit));
	const top = children.slice(0, keep);
	const rest = children.slice(top.length);
	let largest = 0;
	for (const child of children) {
		if (child.bytes > largest) largest = child.bytes;
	}
	const rows: BreakdownRow[] = top.map((child, index) => ({
		kind: 'dir',
		path: child.path,
		name: child.name,
		bytes: child.bytes,
		share: ratioOf(child.bytes, node.bytes),
		relative: ratioOf(child.bytes, largest),
		color: (index % 5) + 1,
		count: 1,
		truncated: child.truncated
	}));
	if (rest.length > 0) {
		let bytes = 0;
		for (const child of rest) bytes += child.bytes;
		rows.push({
			kind: 'other',
			path: '',
			name: '',
			bytes,
			share: ratioOf(bytes, node.bytes),
			relative: ratioOf(bytes, largest),
			color: 0,
			count: rest.length,
			truncated: rest.some((child) => child.truncated)
		});
	}
	return rows;
}

// ── Tree navigation ────────────────────────────────────────────────

/** The node at `path`, or `null` when the report does not carry it. */
export function findNode(root: StorageNode, path: string): StorageNode | null {
	if (root.path === path) return root;
	for (const child of root.children) {
		const found = findNode(child, path);
		if (found) return found;
	}
	return null;
}

/**
 * Every node from the root down to (and including) `path`.
 *
 * Used for the drill-down breadcrumb: `[]` when `path` is not in the report, so
 * the page falls back to the root rather than rendering a broken trail.
 */
export function ancestors(root: StorageNode, path: string): StorageNode[] {
	const trail: StorageNode[] = [];
	const walk = (node: StorageNode): boolean => {
		trail.push(node);
		if (node.path === path) return true;
		for (const child of node.children) {
			if (walk(child)) return true;
		}
		trail.pop();
		return false;
	};
	return walk(root) ? trail : [];
}

// ── Honest reporting ───────────────────────────────────────────────

/** Catalog key naming the bound that stopped a walk. */
export function stoppedReasonKey(stopped: string): string {
	switch (stopped) {
		case 'depth':
			return 'storage.stopped.depth';
		case 'entries':
			return 'storage.stopped.entries';
		case 'time':
			return 'storage.stopped.time';
		case 'report':
			return 'storage.stopped.report';
		default:
			return 'storage.stopped.unknown';
	}
}

/**
 * The "this answer is partial, and here is why" sentence, or `null` when the
 * report covers the whole tree.
 *
 * Two different reasons are kept apart on purpose: a bound stopped the walk
 * (`stopped`), or directories could not be read (`unreadable`). Both make the
 * totals a lower bound, and neither may be silently presented as complete.
 */
export function partialNotice(
	report: Pick<StorageReport, 'complete' | 'stopped' | 'unreadable'>,
	t: Translator
): string | null {
	if (report.complete) return null;
	if (report.stopped !== '') {
		return t('storage.stoppedEarly', { reason: t(stoppedReasonKey(report.stopped)) });
	}
	if (report.unreadable > 0) {
		return t('storage.unreadable', { count: report.unreadable });
	}
	return t('storage.incomplete');
}

/**
 * The hardlink footnote: shared bytes are counted once, or — in the one case
 * where the inode set filled up — the totals are an upper bound.
 */
export function hardlinkNotice(
	report: Pick<
		StorageReport,
		'hardlink_dedup' | 'duplicate_hardlink_bytes' | 'duplicate_hardlink_names'
	>,
	t: Translator,
	bytes: (value: number) => string
): string | null {
	if (!report.hardlink_dedup) return t('storage.hardlinksUnavailable');
	if (report.duplicate_hardlink_names === 0) return null;
	return t('storage.hardlinks', {
		bytes: bytes(report.duplicate_hardlink_bytes),
		count: report.duplicate_hardlink_names
	});
}

// ── Progress ───────────────────────────────────────────────────────

/** Poll only while the scan is running; a finished report is static. */
export function shouldKeepPolling(status: ScanStatus | null): boolean {
	return status !== null && status.running;
}

/**
 * The live progress sentence: entries inspected, bytes counted, time spent.
 *
 * The byte count is the scan's *result so far*, not a fraction of a known total
 * — nothing knows how large the tree is until it has been walked — so the page
 * shows an indeterminate bar plus this sentence rather than inventing a
 * percentage. The three formatters are injected so this module holds no locale
 * and a test can assert the exact numbers without depending on one.
 */
export function progressText(
	status: Pick<ScanStatus, 'entries' | 'bytes' | 'elapsed_ms'>,
	t: Translator,
	bytes: (value: number) => string,
	elapsed: (seconds: number) => string,
	numbers: (value: number) => string
): string {
	return t('storage.progressText', {
		entries: numbers(status.entries),
		bytes: bytes(status.bytes),
		elapsed: elapsed(Math.round(status.elapsed_ms / 1000))
	});
}

/** The finished-scan summary: total, file and folder counts, time taken. */
export function summaryText(
	report: Pick<StorageReport, 'bytes' | 'files' | 'dirs' | 'elapsed_ms'>,
	t: Translator,
	bytes: (value: number) => string,
	elapsed: (seconds: number) => string,
	numbers: (value: number) => string
): string {
	return t('storage.summary', {
		bytes: bytes(report.bytes),
		files: numbers(report.files),
		dirs: numbers(report.dirs),
		elapsed: elapsed(Math.round(report.elapsed_ms / 1000))
	});
}

/** The bounds line, so every limit the answer ran under is on screen. */
export function boundsText(
	bounds: ScanBounds,
	t: Translator,
	numbers: (value: number) => string
): string {
	return t('storage.bounds', {
		depth: numbers(bounds.max_depth),
		entries: numbers(bounds.max_entries),
		seconds: numbers(Math.round(bounds.max_duration_ms / 1000)),
		nodes: numbers(bounds.max_report_nodes)
	});
}

// ── Deep links into /files ─────────────────────────────────────────

/**
 * `/files?path=<folder>` — the deep link the Files page already reads on mount
 * (`new URLSearchParams(window.location.search).get('path')`, which also strips
 * a leading `/fs/`). Paths in a report are `/fs`-relative, so `tank/media`
 * becomes `tank%2Fmedia` here and is decoded back to `tank/media` there.
 *
 * Deliberately local rather than imported from `universal-search.ts`: that
 * module belongs to the command palette, and this page's destination format is
 * one line that its own test pins.
 */
export function directoryHref(path: string): string {
	const directory = path.replace(/^\/fs\/?/, '').replace(/\/+$/, '');
	return directory === '' ? '/files' : `/files?path=${encodeURIComponent(directory)}`;
}

/** `/files?path=<containing folder>` for a file — "show me where this lives". */
export function containingDirectoryHref(filePath: string): string {
	const trimmed = filePath.replace(/^\/fs\/?/, '').replace(/\/+$/, '');
	const cut = trimmed.lastIndexOf('/');
	return directoryHref(cut <= 0 ? '' : trimmed.slice(0, cut));
}
