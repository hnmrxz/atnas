/**
 * Photos / media page — everything that can be decided without a browser.
 *
 * Why a separate module: the page has to be honest about three things that are
 * easy to fake and hard to test inside a `+page.svelte`:
 *
 *  1. **The scan is bounded.** `/api/files/browse` lists ONE directory per
 *     request (`engine/atnas-engine/src/main.rs::files_browse_handler`), so a
 *     photo wall has to walk the tree itself. Walking "everything under /fs" is
 *     unbounded by construction, so the walk is a breadth-first scan with an
 *     explicit budget (`PHOTO_SCAN_BUDGET`) that stops instead of growing. The
 *     budget arithmetic is asserted here, not in the template.
 *  2. **Dates come from the listing or not at all.** The browse API does return
 *     `modified` for every entry, but it is `0` when the engine cannot read the
 *     metadata (`unwrap_or(0)`). A `0` is "unknown", never "1 January 1970", so
 *     the moment one image has no date the wall switches to a flat grid rather
 *     than inventing a month for it.
 *  3. **Index arithmetic.** Previous/next wrap, direct jumps clamp, and an empty
 *     list has no current image. Pure functions keep that out of the keyboard
 *     handler where only a browser could check it.
 *
 * The images themselves are served by the SAME endpoint the Files page already
 * uses: `/api/files/content?path=…`. There is no thumbnail route — the browser
 * downloads the original and scales it. See `PhotoWall.svelte` for why that is
 * the honest limitation of this round.
 */

import { fileCategory, type FileEntry } from './files-view';
import { formatComponents } from './format';
import type { Locale } from './i18n/i18n.svelte';

// ── Images and their URLs ───────────────────────────────────────────────────

/** One image in the wall: a browse entry plus the directory it was found in. */
export type PhotoImage = FileEntry & {
	/** Directory under /fs that held the entry; '' means the /fs root itself. */
	dir: string;
};

/**
 * Is this browse entry an image the wall should show?
 *
 * Reuses `fileCategory` from `files-view.ts`, so the wall and the Files page
 * cannot disagree about what counts as an image (same extension table, same
 * lower-casing). Directories are never images even when named `holiday.jpg`.
 */
export function isImageEntry(entry: FileEntry): boolean {
	return !entry.is_dir && fileCategory(entry.name) === 'image';
}

/** Path under /fs, exactly what `/api/files/browse` and `…/content` expect. */
export function photoPath(image: PhotoImage): string {
	return image.dir ? `${image.dir}/${image.name}` : image.name;
}

/**
 * The authenticated content URL for one image.
 *
 * This is the same URL shape as `contentUrl()` in
 * `routes/files/+page.svelte` — same endpoint, same `encodeURIComponent` — with
 * the directory carried on the image instead of a page-level `currentPath`.
 * Browsers send the session cookie automatically on same-origin <img> requests,
 * so no `?token=` is involved and no bytes are reprocessed on the way out.
 */
export function photoContentUrl(image: PhotoImage): string {
	return `/api/files/content?path=${encodeURIComponent(photoPath(image))}`;
}

// ── The bounded scan ────────────────────────────────────────────────────────

export interface PhotoScanBudget {
	/** Directory listings a single scan may issue, in total. */
	maxDirs: number;
	/** Directory levels below the chosen root. 0 = only the root itself. */
	maxDepth: number;
	/** Images collected before the scan stops. */
	maxImages: number;
	/** Browse requests in flight at once. */
	maxConcurrent: number;
}

/**
 * Chosen bound, not a guess: a NAS photo library is typically
 * `/fs/<pool>/photos/<year>/<event>/<file>`, which is 4 path segments under a
 * pool — so 3 levels below a folder the operator explicitly picked covers
 * `<year>/<event>/<file>` and stops before a shared folder that happens to be
 * enormous. 40 listings × one `readdir` each is a single-digit-millisecond
 * syscall per request on the engine side; 200 images is what a phone can
 * scroll before the browser starts discarding decoded bitmaps. Raising any of
 * these is a product decision, and it changes one constant, not the walk.
 */
export const PHOTO_SCAN_BUDGET: PhotoScanBudget = {
	maxDirs: 40,
	maxDepth: 3,
	maxImages: 200,
	maxConcurrent: 4
};

export interface PhotoScanState {
	/** Listings already issued (in flight or finished). */
	dirsListed: number;
	/** Images collected so far. */
	imagesFound: number;
}

/** Is there budget left for at least one more listing? */
export function scanWithinBudget(
	state: PhotoScanState,
	budget: PhotoScanBudget = PHOTO_SCAN_BUDGET
): boolean {
	return state.dirsListed < budget.maxDirs && state.imagesFound < budget.maxImages;
}

/**
 * How many of the queued directories to fetch in this round.
 *
 * Three independent caps, and the answer is the smallest: what is queued, what
 * the concurrency limit allows, and what the remaining directory budget pays
 * for. Returning `0` means "stop" — the caller must not fetch to "fill" a
 * batch, because that is exactly how an unbounded walk starts.
 */
export function scanBatchSize(
	queued: number,
	state: PhotoScanState,
	budget: PhotoScanBudget = PHOTO_SCAN_BUDGET
): number {
	if (queued <= 0 || !scanWithinBudget(state, budget)) return 0;
	return Math.max(0, Math.min(queued, budget.maxConcurrent, budget.maxDirs - state.dirsListed));
}

/**
 * May the scan descend into directories found at `depth`?
 *
 * `depth` is the depth of the listing that found them: the root listing is
 * depth 0, so its children are depth 1. With `maxDepth: 3` the scan lists
 * levels 1, 2 and 3 below the root and does not queue level 4.
 */
export function scanCanDescend(depth: number, budget: PhotoScanBudget = PHOTO_SCAN_BUDGET): boolean {
	return depth < budget.maxDepth;
}

/**
 * Directories a photo wall must not walk into. Dot-directories are app state
 * (`.thumbnails`, `.Trash-1000`); the rest are the NAS vendors' own bookkeeping
 * that would otherwise fill the wall with thumbnails and deleted files.
 */
export const PHOTO_SCAN_SKIPPED_DIRS: ReadonlySet<string> = new Set([
	'@eaDir', // Synology thumbnails, one copy of every photo
	'@tmp',
	'#recycle', // Synology recycle bin
	'#snapshot' // Synology snapshot shadows: duplicates, not photos
]);

/** May the scan enter this directory? */
export function scanEntersDirectory(name: string): boolean {
	return !name.startsWith('.') && !PHOTO_SCAN_SKIPPED_DIRS.has(name);
}

/**
 * Merge newly listed images into what is already on screen.
 *
 * The scan is incremental, so two batches can only collide if the tree changed
 * mid-scan or a listing was retried; first occurrence wins and the scan order is
 * preserved (`buildPhotoWall` decides the display order).
 */
export function dedupeImages(images: readonly PhotoImage[]): PhotoImage[] {
	const seen = new Set<string>();
	const out: PhotoImage[] = [];
	for (const image of images) {
		const path = photoPath(image);
		if (seen.has(path)) continue;
		seen.add(path);
		out.push(image);
	}
	return out;
}

// ── Grouping by month ───────────────────────────────────────────────────────

export interface PhotoMonthGroup {
	/** `YYYY-MM` in the viewer's local time, which is the month people mean. */
	key: string;
	/**
	 * Index of this group's first image inside `PhotoWall.images`, so a tile can
	 * open the lightbox at the right position without a second lookup table.
	 */
	start: number;
	/** Newest first. */
	images: PhotoImage[];
}

export interface PhotoWall {
	/**
	 * `grouped` when EVERY image carries a modification time; `flat` when at
	 * least one does not. A flat wall has no headings — see the module comment.
	 */
	mode: 'grouped' | 'flat';
	/** Display order; also the order the lightbox steps through. */
	images: PhotoImage[];
	/** Empty in flat mode. Concatenating the groups reproduces `images`. */
	groups: PhotoMonthGroup[];
}

/** `YYYY-MM` for the month an epoch timestamp falls in, in local time. */
export function photoMonthKey(epochSeconds: number): string {
	const date = new Date(epochSeconds * 1000);
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * Localised heading for a `YYYY-MM` key: `March 2024` / `2024年3月`.
 *
 * The key is a month, not an instant, so it is anchored to the 15th of that
 * month at UTC noon before formatting: a date at any edge of the month then
 * formats as the same month in every timezone, and the label never drifts by
 * one for a viewer west of the engine.
 */
export function photoMonthLabel(key: string, locale?: Locale): string {
	const [year, month] = key.split('-').map((part) => Number(part));
	return formatComponents(
		Date.UTC(year, (month || 1) - 1, 15, 12),
		{ year: 'numeric', month: 'long', timeZone: 'utc' },
		locale
	);
}

function compareNames(a: PhotoImage, b: PhotoImage): number {
	return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
}

/** Newest first; equal timestamps fall back to a natural name order. */
function byNewestFirst(a: PhotoImage, b: PhotoImage): number {
	return b.modified - a.modified || compareNames(a, b);
}

/**
 * Turn the scanned images into what the wall renders.
 *
 * Grouped mode: months newest first, images inside a month newest first.
 * Flat mode (any image without a usable timestamp): no headings at all. The
 * dated images still sort newest first because that is free and useful; the
 * undated ones follow in name order. Undated images are never given a month —
 * that would be inventing data.
 */
export function buildPhotoWall(images: readonly PhotoImage[]): PhotoWall {
	if (images.length === 0) return { mode: 'grouped', images: [], groups: [] };

	const dated = images.filter((image) => image.modified > 0);
	const undated = images.filter((image) => image.modified <= 0);

	if (undated.length > 0) {
		return {
			mode: 'flat',
			images: [...dated].sort(byNewestFirst).concat([...undated].sort(compareNames)),
			groups: []
		};
	}

	const buckets = new Map<string, PhotoImage[]>();
	for (const image of [...dated].sort(byNewestFirst)) {
		const key = photoMonthKey(image.modified);
		const bucket = buckets.get(key);
		if (bucket) bucket.push(image);
		else buckets.set(key, [image]);
	}

	const groups: PhotoMonthGroup[] = [];
	let start = 0;
	// `YYYY-MM` sorts lexicographically in calendar order, so reversing it is
	// "newest month first" without parsing the key again.
	for (const key of [...buckets.keys()].sort((a, b) => b.localeCompare(a))) {
		const bucket = buckets.get(key) ?? [];
		groups.push({ key, start, images: bucket });
		start += bucket.length;
	}

	return { mode: 'grouped', images: groups.flatMap((group) => group.images), groups };
}

// ── Lightbox index arithmetic ───────────────────────────────────────────────

/**
 * Clamp a requested position into the list, or `-1` when there is no list.
 * Used for "open tile N" and for Home/End, where a stale index must not point
 * past the end after the wall re-sorted.
 */
export function clampLightboxIndex(index: number, count: number): number {
	if (count <= 0) return -1;
	if (!Number.isFinite(index)) return 0;
	return Math.min(Math.max(Math.trunc(index), 0), count - 1);
}

/**
 * Move `delta` positions through `count` images, wrapping at both ends.
 * A wall is a loop: left from the first image goes to the last, right from the
 * last goes to the first, which is what every photo viewer does.
 */
export function lightboxStep(current: number, delta: number, count: number): number {
	if (count <= 0) return -1;
	if (!Number.isFinite(current) || !Number.isFinite(delta)) return 0;
	const base = clampLightboxIndex(current, count);
	return (((base + Math.trunc(delta)) % count) + count) % count;
}
