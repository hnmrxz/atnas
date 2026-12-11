/**
 * Browse a backup snapshot and restore selected paths — the parts of the Backups
 * page that are ordinary logic rather than DOM.
 *
 * Kept out of the page for the same reason `snapshot-files.ts` and
 * `backupVerify.ts` are: this environment cannot mount a Svelte component, but it
 * can prove the tree flattening, the breadcrumb trail, the selection set, the
 * destination mirror and the report view model, which is where the bugs would be.
 * The page then contains only markup and RPC plumbing.
 *
 * Two rules are deliberately mirrored from the engine so the operator sees the
 * problem before a round trip:
 *
 * * destination placement (`router/backup_restore.rs::destination_error_in`) —
 *   an absolute folder under `/fs/<filesystem>/…`, never `/fs`, the mount root,
 *   the backup repository or the private state directory;
 * * each selected path lands under the destination **by its own name**, so two
 *   selections with the same final name collide (the engine refuses the second
 *   one; the UI warns first).
 *
 * No user-facing English lives here: every label is a catalog key.
 */

import {
	breadcrumbTrail,
	entryDetail,
	flattenEntries,
	leafName,
	normalizePath,
	parentPath
} from './snapshot-files';
import type { BackupJob } from './types';

/** One entry of `backup.browse`, exactly as the engine serializes it. */
export interface BackupBrowseEntry {
	name: string;
	is_dir: boolean;
	/** Bytes for a file, `0` for a directory. */
	size: number;
	/** Unix seconds; `0` when the snapshot records no modification time. */
	modified: number;
}

/** One step of the path shown above the listing. */
export interface BackupBreadcrumb {
	name: string;
	/** Path relative to the snapshot root; empty for the first crumb. */
	path: string;
}

/** One directory level of a backup snapshot (`backup.browse`). */
export interface BackupListing {
	profile_id: string;
	snapshot: string;
	snapshot_label: string;
	snapshot_time: string;
	/** Directory listed, relative to the snapshot root (empty at the root). */
	path: string;
	breadcrumbs: BackupBreadcrumb[];
	entries: BackupBrowseEntry[];
	/** True when the folder held more entries than the engine returns at once. */
	truncated: boolean;
}

/** A row the dialog renders: an entry plus the path it lives at. */
export interface BackupBrowseRow extends BackupBrowseEntry {
	path: string;
}

/** What happened to one selected path (`backup.restore.status` report). */
export type BackupRestoreItemState = 'restored' | 'partial' | 'skipped' | 'failed';

/** The bounds a restore actually ran under, echoed by the report. */
export interface BackupRestoreBounds {
	max_files: number;
	max_bytes: number;
	max_seconds: number;
	max_entries: number;
}

export interface BackupRestoreItem {
	path: string;
	destination: string;
	is_dir: boolean;
	state: BackupRestoreItemState;
	files_planned: number;
	files_restored: number;
	files_skipped: number;
	files_failed: number;
	bytes_restored: number;
	note: string;
}

/** Full report returned by `backup.restore.status`. */
export interface BackupRestoreReport {
	snapshot: string;
	destination: string;
	overwrite: boolean;
	partial: boolean;
	/** The bound that stopped the restore: '' | 'files' | 'bytes' | 'time' | 'entries'. */
	stopped: string;
	bounds: BackupRestoreBounds;
	items: BackupRestoreItem[];
	files_planned: number;
	files_restored: number;
	files_skipped: number;
	files_failed: number;
	bytes_restored: number;
	duration_ms: number;
	summary: string;
}

/** Result of `backup.restore.status`: the job plus its report (present on a
 * failed job too — naming what did not come back is the point). */
export interface BackupRestoreStatus {
	job: BackupJob;
	report: BackupRestoreReport | null;
}

/** Just enough of a filesystem to validate a destination against. */
export interface RestoreFilesystem {
	name: string;
	mounted: boolean;
}

/** One planned destination for a selected path. */
export interface RestoreTarget {
	/** Path inside the snapshot, as selected. */
	path: string;
	/** Final component; the name it takes inside the destination folder. */
	leaf: string;
	/** Absolute destination this item will be written to (empty when invalid). */
	destination: string;
	/** The earlier selected path with the same final name, if any. */
	collision: string | null;
}

/**
 * Rows for the folder currently listed: directories first, then case-insensitive
 * by name, each carrying its own snapshot-relative path so a click never has to
 * rebuild the path from a row index.
 */
export function browseRows(
	entries: readonly BackupBrowseEntry[],
	current: string
): BackupBrowseRow[] {
	return flattenEntries(entries, current);
}

/** Short label for a snapshot: the engine's label, else an id prefix. */
export function browseLabel(listing: Pick<BackupListing, 'snapshot_label' | 'snapshot'>): string {
	if (listing.snapshot_label) return listing.snapshot_label;
	return `snapshot ${listing.snapshot.slice(0, 8)}`;
}

/**
 * Breadcrumb trail for the current folder: the engine's own trail when it sent
 * one (the engine and the UI must not disagree about what `path` means), else the
 * tested fallback the engine mirrors.
 */
export function browseTrail(listing: BackupListing): BackupBreadcrumb[] {
	if (listing.breadcrumbs.length > 0) return listing.breadcrumbs;
	return breadcrumbTrail(browseLabel(listing), listing.path);
}

/** Parent folder of a listing's path; empty at the snapshot root. */
export function browseUp(listing: Pick<BackupListing, 'path'>): string {
	return parentPath(listing.path);
}

/** The row's snapshot-relative path (`browseRows` already computed it). */
export function rowPath(row: Pick<BackupBrowseRow, 'path'>): string {
	return normalizePath(row.path);
}

/** Secondary text for a row: file size, plus the date for both. */
export function browseRowDetail(
	row: Pick<BackupBrowseEntry, 'is_dir' | 'size' | 'modified'>,
	formatBytes: (bytes: number) => string,
	formatDate: (epochSeconds: number) => string
): string {
	return entryDetail(row, formatBytes, formatDate);
}

/**
 * Toggle one path in the selection.
 *
 * A new array is returned (Svelte `$state` reassignment is the house pattern) and
 * the selection keeps selection order, which is the order the engine uses when it
 * decides which of two same-named items claims the destination.
 */
export function toggleSelection(selected: readonly string[], path: string): string[] {
	const normalized = normalizePath(path);
	if (!normalized) return [...selected];
	return selected.includes(normalized)
		? selected.filter((entry) => entry !== normalized)
		: [...selected, normalized];
}

/** Is `path` selected? */
export function isSelected(selected: readonly string[], path: string): boolean {
	return selected.includes(normalizePath(path));
}

/** Selection size, for the dialog's count line. */
export function selectionCount(selected: readonly string[]): number {
	return selected.length;
}

/**
 * Planned destinations for the current selection, mirroring the engine:
 * `appdata/notes.txt` becomes `<destination>/notes.txt`, and a second selection
 * with the same final name is flagged as a collision instead of being merged.
 */
export function restoreTargets(
	destination: string,
	selected: readonly string[]
): RestoreTarget[] {
	const base = destination.trim().replace(/\/+$/, '');
	const claimed = new Map<string, string>();
	return selected.map((path) => {
		const leaf = leafName(path);
		const prior = claimed.get(leaf);
		if (!prior && leaf) claimed.set(leaf, path);
		return {
			path,
			leaf,
			destination: base && leaf ? `${base}/${leaf}` : '',
			collision: prior ?? null
		};
	});
}

/** True when more than one selected item wants the same destination name. */
export function selectionCollides(selected: readonly string[]): boolean {
	const seen = new Set<string>();
	for (const path of selected) {
		const leaf = leafName(path);
		if (!leaf) continue;
		if (seen.has(leaf)) return true;
		seen.add(leaf);
	}
	return false;
}

/**
 * Client-side mirror of the engine's destination rules
 * (`router/backup_restore.rs::destination_error_in`). Returns a catalog key for
 * the problem, or `null` when the folder is acceptable.
 *
 * The engine is the authority: this only keeps an obviously invalid folder from
 * making a round trip, and it names the same rules the engine enforces.
 */
export function destinationProblem(
	destination: string,
	filesystems: readonly RestoreFilesystem[]
): string | null {
	// The engine trims and treats `\` as a separator before looking at the shape.
	const cleaned = destination.trim().replace(/\\/g, '/').replace(/\/+$/, '');
	if (!cleaned) return 'backups.restoreDestinationRequired';
	if (!cleaned.startsWith('/')) return 'backups.restoreDestinationAbsolute';
	const parts = cleaned.split('/').slice(1);
	// `/fs` and `/fs/<filesystem>` are the mount root of every filesystem, never a
	// destination: a restore writes *inside* a filesystem.
	if (parts.length === 0) return 'backups.restoreDestinationRoot';
	if (parts.some((part) => part === '' || part === '.' || part === '..')) {
		return 'backups.restoreDestinationComponents';
	}
	if (parts[0] !== 'fs') return 'backups.restoreDestinationAbsolute';
	if (parts.length < 3) return 'backups.restoreDestinationRoot';
	const filesystem = parts[1];
	if (!filesystems.some((entry) => entry.mounted && entry.name === filesystem)) {
		return 'backups.restoreDestinationFilesystem';
	}
	return null;
}

/**
 * Deep link into the Files page at a restored destination. The Files page's
 * `?path=` is relative to `/fs` (`/files?path=tank/restored`).
 */
export function filesLink(destination: string): string {
	const relative = destination.trim().replace(/^\/fs\/?/, '');
	return `/files?path=${encodeURIComponent(relative)}`;
}

/** True while a restore is still moving, so the dialog keeps polling. */
export function isRestoreActive(job: Pick<BackupJob, 'state'>): boolean {
	return job.state === 'pending' || job.state === 'running';
}

/** Catalog key for a job state. */
export function restoreStateLabelKey(state: string): string {
	return `backups.restoreState.${state}`;
}

/** Catalog key for one report row's verdict. */
export function restoreItemLabelKey(state: BackupRestoreItemState): string {
	return `backups.restoreItem.${state}`;
}

/** Badge variant for a report row: a failure is red, a skip is quiet. */
export function restoreItemBadgeVariant(
	state: BackupRestoreItemState
): 'default' | 'secondary' | 'destructive' | 'outline' {
	switch (state) {
		case 'restored':
			return 'secondary';
		case 'partial':
			return 'default';
		case 'failed':
			return 'destructive';
		case 'skipped':
			return 'outline';
	}
}

/** Progress percentage for a running restore, `0` until the first tick. */
export function restorePercent(job: Pick<BackupJob, 'progress_fraction'>): number {
	return Math.max(0, Math.min(100, Math.round((job.progress_fraction ?? 0) * 100)));
}

/** How often the dialog polls `backup.restore.status`, in milliseconds. */
export const RESTORE_POLL_MS = 1000;
