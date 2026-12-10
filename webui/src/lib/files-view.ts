/**
 * Files-page decisions that can be tested without a browser.
 *
 * Three things live here, all pure:
 *  - file-type classification and byte formatting, shared by the list and the
 *    grid so the two views cannot disagree about what a file is;
 *  - which toolbar controls the page renders. The 375px clipping fix
 *    (UI-BENCHMARK, "375px 下仍未解决的细节") moved Upload / New Folder out of the
 *    toolbar below `lg`, where the mobile bottom action bar already carries
 *    them; that rule is a table so it can be asserted directly instead of
 *    inferred from class names;
 *  - how much of the breadcrumb path survives on a phone.
 *
 * The node test environment has no layout engine and no viewport, so these are
 * plain functions: `+page.svelte` only applies their answers.
 */

import { formatFixed } from './format';

/** One row of a directory listing, as the engine's browse API returns it. */
export interface FileEntry {
	name: string;
	is_dir: boolean;
	size: number;
	modified: number;
}

export type FileCategory = 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'other';

const IMAGE_EXT: ReadonlySet<string> = new Set([
	'jpg',
	'jpeg',
	'png',
	'gif',
	'webp',
	'svg',
	'bmp',
	'avif',
	// HEIC/HEIF are what an iPhone library is made of. The engine cannot DECODE them
	// (no licence-compatible, sandbox-clean HEVC decoder exists - see
	// THIRD-PARTY-LICENSES.md), but it does read their capture date and stored size from
	// the container. They belong in this set: the wall and the Files page can then show
	// them with their real date and fall back to an icon where a thumbnail cannot exist.
	// Leaving them out made every iPhone photo invisible, which is worse than a tile that
	// honestly says it cannot be previewed.
	'heic',
	'heif',
	'ico'
]);

const VIDEO_EXT: ReadonlySet<string> = new Set(['mp4', 'm4v', 'webm', 'ogv', 'mkv', 'avi', 'mov']);

const AUDIO_EXT: ReadonlySet<string> = new Set([
	'mp3',
	'ogg',
	'oga',
	'wav',
	'flac',
	'aac',
	'm4a',
	'wma',
	'opus'
]);

const TEXT_EXT: ReadonlySet<string> = new Set([
	'txt',
	'log',
	'md',
	'csv',
	'conf',
	'cfg',
	'ini',
	'yml',
	'yaml',
	'toml',
	'json',
	'xml',
	'html',
	'htm',
	'css',
	'js',
	'ts',
	'rs',
	'py',
	'sh',
	'bash',
	'nix',
	'c',
	'h',
	'cpp',
	'go',
	'java',
	'rb',
	'php',
	'sql',
	'dockerfile'
]);

const PDF_EXT: ReadonlySet<string> = new Set(['pdf']);

/** Lower-case extension without the dot; '' when the name has none. */
export function fileExt(name: string): string {
	const dot = name.lastIndexOf('.');
	return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/**
 * Bucket a filename by extension. Only used to choose an icon / preview
 * strategy; the engine remains the authority on what a file really is.
 */
export function fileCategory(name: string): FileCategory {
	const ext = fileExt(name);
	if (IMAGE_EXT.has(ext)) return 'image';
	if (VIDEO_EXT.has(ext)) return 'video';
	if (AUDIO_EXT.has(ext)) return 'audio';
	if (PDF_EXT.has(ext)) return 'pdf';
	if (TEXT_EXT.has(ext)) return 'text';
	return 'other';
}

/** Human byte size; directories and unknown sizes read as an em dash.
 *
 * Same thresholds, same units, same precision as before — only the number
 * itself now uses the locale's decimal separator (`formatFixed`), so the files
 * list agrees with every other size in the UI. */
export function formatSize(bytes: number): string {
	if (bytes === 0) return '—';
	if (bytes < 1024) return `${formatFixed(bytes, 0)} B`;
	if (bytes < 1024 * 1024) return `${formatFixed(bytes / 1024, 1)} KiB`;
	if (bytes < 1024 * 1024 * 1024) return `${formatFixed(bytes / (1024 * 1024), 1)} MiB`;
	return `${formatFixed(bytes / (1024 * 1024 * 1024), 1)} GiB`;
}

// ── Toolbar: what to keep below `lg` ────────────────────────────────────────

/**
 * Exactly Tailwind's `lg:min-width`. `compact` means "below lg": the width at
 * which `FilesMobileActionBar` is on screen.
 */
export const FILES_COMPACT_QUERY = '(max-width: 1023.98px)';

export type FilesToolbarActionId = 'up' | 'upload' | 'newFolder' | 'showHidden';

/** The page state the toolbar decision depends on. */
export interface FilesToolbarContext {
	/** Below `lg`: the bottom action bar duplicates the create/upload actions. */
	compact: boolean;
	/** At `/fs` top level: nothing to upload into or create in. */
	isRoot: boolean;
	/** Inside a read-only external drive. */
	inExternal: boolean;
	/** `currentPath` is non-empty, so Up has somewhere to go. */
	hasParent: boolean;
}

export type FilesToolbarVisibility = Record<FilesToolbarActionId, boolean>;

/**
 * Which toolbar controls render. Total over every action on purpose: adding a
 * control should force a decision here rather than appear in the template by
 * default.
 *
 * Below `lg` the create/upload buttons are dropped because the bottom action
 * bar is already on screen with the same actions; rendering both copies is what
 * pushed "New Folder" off the right edge at 375px. Navigation (breadcrumbs, Up)
 * is not duplicated by that bar, so it stays.
 */
export function filesToolbarVisibility(ctx: FilesToolbarContext): FilesToolbarVisibility {
	const canWrite = !ctx.isRoot && !ctx.inExternal;
	return {
		up: ctx.hasParent,
		upload: canWrite && !ctx.compact,
		newFolder: canWrite && !ctx.compact,
		// A filter rather than an action, and the bar has no copy of it: it
		// keeps its place at every width.
		showHidden: true
	};
}

// ── Breadcrumbs: how much of the path survives on a phone ──────────────────

export interface Breadcrumb {
	label: string;
	path: string;
}

/** Trailing crumbs kept in the compact toolbar: the current directory and its
 * parent, which is what people navigate back through. */
export const COMPACT_BREADCRUMB_TAIL = 2;

export interface BreadcrumbPlan {
	/** Crumbs to render, in path order (never includes a duplicate). */
	visible: Breadcrumb[];
	/** Number of middle crumbs hidden behind the ellipsis; 0 if none. */
	collapsedCount: number;
}

/**
 * Decide which breadcrumbs render.
 *
 * On a phone a deep path cannot fit next to the controls, and the alternatives
 * are not equal:
 *  - wrapping grows the toolbar by a row per directory, and one long segment
 *    still overflows;
 *  - horizontal scrolling hides content behind a gesture with no affordance and
 *    is the exact pattern the benchmark recorded as a bug (clipped but
 *    "scrollable", so the assertion passed while the button was invisible);
 *  - truncation keeps one fixed-height row, always shows the current directory,
 *    and the dropped ancestors are one Up press away.
 *
 * So the compact plan keeps the last `tail` crumbs and reports how many were
 * collapsed, so the caller can render a labelled ellipsis. At `lg` and above
 * every crumb renders, unchanged from before.
 */
export function breadcrumbPlan(
	crumbs: readonly Breadcrumb[],
	compact: boolean,
	tail = COMPACT_BREADCRUMB_TAIL
): BreadcrumbPlan {
	if (!compact || crumbs.length <= tail) {
		return { visible: [...crumbs], collapsedCount: 0 };
	}
	const collapsedCount = crumbs.length - tail;
	return { visible: crumbs.slice(collapsedCount), collapsedCount };
}
