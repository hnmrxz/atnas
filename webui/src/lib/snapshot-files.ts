/**
 * Snapshot file browser + restore view model — the parts of `/snapshots` that
 * are ordinary logic rather than DOM.
 *
 * Kept out of the page for the same reason `files-view.ts` and `downloads.ts` are:
 * this environment cannot mount a Svelte component, but it can prove the tree
 * flattening, the breadcrumb trail and the restore-state machine, which is where
 * the bugs would be. The page then contains only markup and RPC plumbing.
 *
 * No user-facing English lives here: every label is a catalog key, and the one
 * formatter takes the translator in, so a test asserts the exact key instead of
 * asserting English copy.
 *
 * The engine side is `engine/atnas-engine/src/router/snapshot_files.rs`, which
 * serves the same field names the file browser uses (`name`, `is_dir`, `size`,
 * `modified`) and builds the breadcrumb trail itself — the server is the single
 * source of truth for what a path inside a snapshot means.
 */

/** One entry of `snapshot_files.list`, exactly as the engine serializes it. */
export interface SnapshotEntry {
	name: string;
	is_dir: boolean;
	/** Bytes for a file, `0` for a directory. */
	size: number;
	/** Unix seconds; `0` when the filesystem reported no modification time. */
	modified: number;
}

/** One step of the path shown above the listing. */
export interface SnapshotBreadcrumb {
	/** Display name; the snapshot label (`subvolume@snapshot`) for the first crumb. */
	name: string;
	/** Path relative to the snapshot root; empty for the first crumb. */
	path: string;
}

export interface SnapshotListing {
	filesystem: string;
	snapshot: string;
	subvolume: string;
	/** Directory listed, relative to the snapshot root (empty at the root). */
	path: string;
	snapshot_label: string;
	breadcrumbs: SnapshotBreadcrumb[];
	entries: SnapshotEntry[];
	/** True when the directory held more rows than the engine returns at once. */
	truncated: boolean;
}

/** A snapshot as `snapshot.list` reports it (only the fields this page uses). */
export interface SnapshotInfo {
	name: string;
	subvolume: string;
	filesystem: string;
	path: string;
	read_only: boolean;
	/** Unix seconds; older engines omit it. */
	created_at?: number | null;
}

export type SnapshotRestoreState = 'running' | 'succeeded' | 'refused' | 'failed' | 'cancelled';

/** One `atnas_common::jobs::Job` from `snapshot_files.restore.status`. */
export interface SnapshotRestoreJob {
	id: string;
	kind: string;
	filesystem: string;
	/** Absolute live destination of the restore. */
	target: string;
	state: SnapshotRestoreState;
	started_at: number;
	finished_at: number | null;
	error: string | null;
	cancel_requested: boolean;
	progress?: {
		bytes_done: number;
		bytes_total: number;
		current: string;
		errors: string[];
		error_count: number;
	} | null;
}

export type Translator = (key: string, params?: Record<string, string | number>) => string;

/** A row the browser renders: an entry plus the path it lives at. */
export interface SnapshotRow extends SnapshotEntry {
	/** Path relative to the snapshot root, ready to send back as `path`. */
	path: string;
}

/**
 * Flatten `entries` into render rows for the directory currently being browsed:
 * directories first, then case-insensitive by name (the order the engine already
 * returns, re-applied because the client also filters), each row carrying its own
 * path so a click never has to rebuild the path from the row index.
 */
export function flattenEntries(
	entries: readonly SnapshotEntry[],
	current: string
): SnapshotRow[] {
	return [...entries]
		.sort((left, right) => {
			if (left.is_dir !== right.is_dir) return left.is_dir ? -1 : 1;
			return left.name.toLowerCase().localeCompare(right.name.toLowerCase());
		})
		.map((entry) => ({ ...entry, path: childPath(current, entry.name) }));
}

/** Path of a child of `current`, with no leading or doubled separators. */
export function childPath(current: string, name: string): string {
	const base = normalizePath(current);
	return base ? `${base}/${name}` : name;
}

/**
 * Secondary text for a browser row: the size for a file, plus the modification
 * date for both.
 *
 * `0` means "the engine could not read it", not "1970": an unreadable entry is
 * shown without a date rather than with a fabricated one.
 */
export function entryDetail(
	row: Pick<SnapshotEntry, 'is_dir' | 'size' | 'modified'>,
	formatBytes: (bytes: number) => string,
	formatDate: (epochSeconds: number) => string
): string {
	const parts: string[] = [];
	if (!row.is_dir) parts.push(formatBytes(row.size));
	if (row.modified > 0) parts.push(formatDate(row.modified));
	return parts.join(' \u00b7 ');
}

/** Path of the parent directory; empty at the snapshot root. */
export function parentPath(current: string): string {
	const parts = normalizePath(current).split('/').filter(Boolean);
	parts.pop();
	return parts.join('/');
}

/** Final component of a path (`"photos/2026/img.jpg"` → `"img.jpg"`). */
export function leafName(path: string): string {
	const parts = normalizePath(path).split('/').filter(Boolean);
	return parts[parts.length - 1] ?? '';
}

/** Strip leading/trailing separators so paths compare and join consistently. */
export function normalizePath(path: string): string {
	return path.replace(/^\/+/, '').replace(/\/+$/, '');
}

/**
 * Breadcrumb trail for the current directory.
 *
 * The engine sends it, and that is what the page renders: the engine and the UI
 * must not disagree about what `path` means. This helper exists for the two cases
 * the server's trail cannot cover — a listing rendered from a stale payload after
 * a failed refresh — and it is the tested definition the server mirrors
 * (`breadcrumbs()` in `snapshot_files.rs`).
 */
export function breadcrumbTrail(
	snapshotLabel: string,
	current: string
): SnapshotBreadcrumb[] {
	const trail: SnapshotBreadcrumb[] = [{ name: snapshotLabel, path: '' }];
	const parts = normalizePath(current).split('/').filter(Boolean);
	let walked = '';
	for (const part of parts) {
		walked = walked ? `${walked}/${part}` : part;
		trail.push({ name: part, path: walked });
	}
	return trail;
}

/** The trail to render for a listing, preferring the engine's own. */
export function trailForListing(listing: SnapshotListing): SnapshotBreadcrumb[] {
	if (listing.breadcrumbs.length > 0) return listing.breadcrumbs;
	return breadcrumbTrail(snapshotLabel(listing), listing.path);
}

/** `subvolume@snapshot`, falling back to the snapshot name. */
export function snapshotLabel(listing: {
	snapshot_label?: string;
	subvolume?: string;
	snapshot: string;
}): string {
	if (listing.snapshot_label) return listing.snapshot_label;
	if (listing.subvolume) return `${listing.subvolume}@${listing.snapshot}`;
	return listing.snapshot;
}

/**
 * The live destination path for a restore: `directory` plus the source's own
 * file name. The engine takes the complete destination path, so the page never
 * asks the operator to retype the name.
 */
export function restoreDestination(directory: string, sourcePath: string): string {
	const leaf = leafName(sourcePath);
	const base = directory.trim().replace(/\/+$/, '');
	if (!leaf || !base) return '';
	return `${base}/${leaf}`;
}

/**
 * Client-side mirror of the engine's snapshot-name rules
 * (`validate_snapshot_name`). The engine is the authority; this only keeps an
 * obviously invalid name from making a round trip.
 */
export function isSnapshotName(name: string): boolean {
	if (name.length === 0 || name.length > 200) return false;
	if (name === '.' || name === '..') return false;
	if (name.includes('/') || name.includes('\\') || name.includes('@')) return false;
	// eslint-disable-next-line no-control-regex
	return !/[\u0000-\u001f\u007f]/.test(name);
}

/** Restore states that are still moving, so polling has something to wait for. */
export function isRestoreActive(job: Pick<SnapshotRestoreJob, 'state'>): boolean {
	return job.state === 'running';
}

/** True while any restore is running; the page polls only then. */
export function shouldKeepPolling(jobs: readonly Pick<SnapshotRestoreJob, 'state'>[]): boolean {
	return jobs.some(isRestoreActive);
}

/** Catalog key for a job state — one key per engine state, no fallback copy. */
export function restoreStateLabelKey(state: SnapshotRestoreState): string {
	return `snapshots.state.${state}`;
}

/** Badge variant for a state: `destructive` is a real failure, cancelled is quiet. */
export function restoreBadgeVariant(
	state: SnapshotRestoreState
): 'default' | 'secondary' | 'destructive' | 'outline' {
	switch (state) {
		case 'running':
			return 'default';
		case 'succeeded':
			return 'secondary';
		case 'failed':
		case 'refused':
			return 'destructive';
		case 'cancelled':
			return 'outline';
	}
}

/**
 * Percentage for a restore's progress bar, or `null` when the total is unknown —
 * a directory's size is not known before the walk, so the bar renders
 * indeterminate rather than inventing a number.
 */
export function restorePercent(
	job: Pick<SnapshotRestoreJob, 'progress'>
): number | null {
	const progress = job.progress;
	if (!progress || progress.bytes_total <= 0) return null;
	return Math.max(0, Math.min(100, (progress.bytes_done / progress.bytes_total) * 100));
}

/** Human sentence for the bar's `aria-valuetext`. */
export function restoreProgressText(
	job: Pick<SnapshotRestoreJob, 'progress'>,
	t: Translator,
	formatBytes: (bytes: number) => string
): string {
	const done = formatBytes(job.progress?.bytes_done ?? 0);
	const percent = restorePercent(job);
	if (percent === null) return t('snapshots.progressUnknown', { done });
	return t('snapshots.progressKnown', {
		done,
		total: formatBytes(job.progress?.bytes_total ?? 0),
		percent: Math.round(percent)
	});
}

/** Newest first, so a restore just started appears at the top of the list. */
export function sortedRestores(
	jobs: readonly SnapshotRestoreJob[]
): SnapshotRestoreJob[] {
	return [...jobs].sort((left, right) => right.started_at - left.started_at);
}

/** How often to poll while a restore is running, in milliseconds. */
export const RESTORE_POLL_MS = 2000;
