/**
 * Files-page decisions for the archive (compress / extract) and batch-rename
 * flows that can be tested without a browser.
 *
 * Same split as `files-view.ts`: the engine owns the truth (it re-validates
 * every name and every path), and these functions mirror only the part the
 * dialog needs *before* a request — the default archive name, whether a row is
 * a `.zip`, which typed names the form can already refuse, and how a dry-run
 * report becomes the preview the operator confirms.
 *
 * The mirror exists so a typo in a name is not a round trip, not as a security
 * boundary: `validate_rename_name` / `archive_file_name` on the engine remain
 * authoritative, and the UI never sends a plan it did not receive from a dry
 * run.
 */

/** One row of a directory listing, reduced to what naming decisions need. */
export interface ArchiveEntryLike {
	name: string;
	is_dir: boolean;
}

/**
 * Why a typed name cannot be used. The page maps each to a catalogue key, so a
 * problem is translated rather than echoed as English.
 */
export type NameProblem = 'empty' | 'whitespace' | 'separator' | 'control' | 'dot' | 'tooLong';

/** `NAME_MAX` on Linux, in bytes — the engine caps at the same number. */
const MAX_NAME_BYTES = 255;

/**
 * Validate one file name leaf. Mirrors the engine's `validate_rename_name`:
 * one component, no separators, no `.`/`..`, no control characters, capped in
 * bytes (not characters — a name is a byte string on the filesystem).
 */
export function fileLeafProblem(name: string): NameProblem | null {
	if (name.trim() === '') return 'empty';
	if (name !== name.trim()) return 'whitespace';
	for (const character of name) {
		const code = character.codePointAt(0) ?? 0;
		if (code < 0x20 || code === 0x7f) return 'control';
	}
	if (name.includes('/') || name.includes('\\')) return 'separator';
	if (name === '.' || name === '..') return 'dot';
	// `TextEncoder` counts UTF-8 bytes; 255 of them is the filesystem limit.
	if (new TextEncoder().encode(name).length > MAX_NAME_BYTES) return 'tooLong';
	return null;
}

/** [`fileLeafProblem`] under the name the page uses for batch rename. */
export const renameNameProblem = fileLeafProblem;

/**
 * The archive name the dialog starts with. A folder keeps its own name; a file
 * drops one extension (`report.txt` → `report.zip`) because
 * `report.txt.zip` reads like a mistake.
 */
export function defaultArchiveName(entries: ArchiveEntryLike[]): string {
	if (entries.length !== 1) return 'archive.zip';
	const entry = entries[0];
	if (entry.is_dir) return `${entry.name}.zip`;
	const dot = entry.name.lastIndexOf('.');
	if (dot > 0) return `${entry.name.slice(0, dot)}.zip`;
	return `${entry.name}.zip`;
}

/** Whether a listing row can be offered the Extract action. */
export function isZipArchive(name: string): boolean {
	return name.toLowerCase().endsWith('.zip');
}

/** One row of the engine's dry-run report (`POST /api/files/rename/batch`). */
export interface PlannedRenameRow {
	path: string;
	from_name: string;
	new_name: string;
	to: string;
	status: 'ok' | 'noop' | 'invalid' | 'conflict';
	reason: string;
}

export interface BatchRenameSummary {
	ok: number;
	noop: number;
	invalid: number;
	conflict: number;
}

export interface BatchRenameReport {
	dry_run: boolean;
	applied: boolean;
	items: PlannedRenameRow[];
	summary: BatchRenameSummary;
	error?: string | null;
}

/**
 * The engine's per-row reason literals, mapped to catalogue keys.
 *
 * The literal table is finite because the engine builds these strings itself
 * (`plan_batch_rename` / the handler); anything else in `reason` is data and is
 * shown unchanged — the same rule `restMessages.ts` applies to HTTP errors.
 */
const REASON_KEYS: Record<string, string> = {
	'the new name is empty': 'files.batchRename.problem.empty',
	'the new name starts or ends with whitespace': 'files.batchRename.problem.whitespace',
	'the new name contains control characters': 'files.batchRename.problem.control',
	'the new name contains a path separator': 'files.batchRename.problem.separator',
	'the new name is not a valid file name': 'files.batchRename.problem.dot',
	'the new name is longer than 255 bytes': 'files.batchRename.problem.tooLong',
	'the path must include a filesystem and directory': 'files.batchRename.reason.noDir',
	'this path appears more than once in the batch': 'files.batchRename.reason.duplicateRow',
	'another item in this batch renames to the same name': 'files.batchRename.reason.duplicateName',
	'a file with that name already exists': 'files.batchRename.reason.exists',
	'the path is not available in this session': 'files.batchRename.reason.scope',
	'cannot rename filesystem or subvolume roots — use the Subvolumes page':
		'files.batchRename.reason.root',
	'cannot rename block subvolume contents — manage via the Subvolumes page':
		'files.batchRename.reason.block',
	'restore items from the recycle bin instead of renaming them': 'files.batchRename.reason.trash'
};

/** Catalogue key for a known engine reason, or `null` for data. */
export function batchRenameReasonKey(reason: string): string | null {
	return Object.prototype.hasOwnProperty.call(REASON_KEYS, reason) ? REASON_KEYS[reason] : null;
}

/**
 * Can the confirm button run? Only a clean report may: all-or-nothing is the
 * engine's rule, so the button says the same thing the request would.
 */
export function canApplyBatchRename(report: BatchRenameReport | null): boolean {
	if (!report || report.applied) return false;
	const { ok, invalid, conflict } = report.summary;
	return ok > 0 && invalid === 0 && conflict === 0;
}

/**
 * How many rows the batch would actually rename. A batch of only-unchanged rows
 * is not an error but has nothing to do, so the confirm button stays off.
 */
export function batchRenamePlanCount(report: BatchRenameReport | null): number {
	return report?.summary.ok ?? 0;
}

/** Rows to render, in the order the engine answered (submission order). */
export function batchRenameRows(report: BatchRenameReport | null): PlannedRenameRow[] {
	return report?.items ?? [];
}
