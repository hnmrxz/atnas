/**
 * Thumbnail URLs and the tile fallback, shared by the Photos wall and the Files
 * grid.
 *
 * Three decisions live here so a browser is not needed to assert them:
 *
 *  1. **Which URL a tile asks for.** `/api/files/thumbnail` is a real engine
 *     route (`engine/nasty-engine/src/thumbnail.rs`): it decodes the image,
 *     cover-crops it to a square, encodes one small JPEG and caches it on disk.
 *     The size is one of three fixed values the engine accepts, because a
 *     one-off size per tile would fill the cache with near-duplicates.
 *  2. **How a tile degrades.** A thumbnail can fail for reasons the listing
 *     cannot know: a 401 after the session expired, a 404 because the file was
 *     deleted since the scan, a 413/415/422 for a file the engine will not
 *     decode, or a 501 from an older engine that has no thumbnail route. An
 *     `<img>` gives the page no status code, only an error event, so the tile
 *     tries the original bytes once and only then shows the type icon.
 *  3. **The cache-busting hint.** `v` is the listing's modification time. The
 *     engine keys its cache on the real `stat` and never trusts `v`; the hint
 *     is what lets the response carry `immutable` (a versioned URL can be
 *     cached forever) instead of a short revalidation window.
 */

// ── Endpoint, sizes and URLs ────────────────────────────────────────────────

/** The engine route. Kept in one place so no component invents its own copy. */
export const THUMBNAIL_ENDPOINT = '/api/files/thumbnail';

/**
 * The content endpoint a thumbnail URL may be derived from. Literal (not built
 * from another constant) so this module stays the single place that names both
 * file endpoints.
 */
const CONTENT_ENDPOINT = '/api/files/content';

/** Must match `SIZES` in `engine/nasty-engine/src/thumbnail.rs`. */
export const THUMBNAIL_SIZES = [128, 256, 512] as const;

export type ThumbnailSize = (typeof THUMBNAIL_SIZES)[number];

/** The size a photo/files tile asks for: sharp enough for a 1x tile, cheap. */
export const THUMBNAIL_SIZE: ThumbnailSize = 256;

/** Is this a size the engine will accept? (Anything else is a 400 there.) */
export function isThumbnailSize(value: number): value is ThumbnailSize {
	return (THUMBNAIL_SIZES as readonly number[]).includes(value);
}

/**
 * Thumbnail URL for a path under `/fs` (what `/api/files/browse` calls `path`).
 *
 * Percent-encoding matches the content URL the Files page already builds
 * (`encodeURIComponent`), so a filename with spaces or `#` behaves the same in
 * both endpoints. `modified` adds the version hint when the listing had one;
 * `0` means "unknown", and then the URL is unversioned on purpose.
 */
export function thumbnailUrl(
	path: string,
	size: ThumbnailSize = THUMBNAIL_SIZE,
	modified = 0
): string {
	let url = `${THUMBNAIL_ENDPOINT}?path=${encodeURIComponent(path)}&size=${size}`;
	if (Number.isFinite(modified) && modified > 0) {
		url += `&v=${Math.trunc(modified)}`;
	}
	return url;
}

/**
 * Derive a thumbnail URL from the original-bytes URL a page already builds.
 *
 * The Files page owns its URL builder (`contentUrl(entry)`) and other work is
 * editing that page, so the grid reads the `path` back out of the URL it is
 * handed instead of knowing the page's path arithmetic. A URL that is not the
 * files-content endpoint (or has no `path`) returns `null`: the tile then shows
 * the original, which is the pre-thumbnail behaviour, never a broken image.
 */
export function thumbnailFromContentUrl(
	contentUrl: string,
	size: ThumbnailSize = THUMBNAIL_SIZE,
	modified = 0
): string | null {
	if (!contentUrl.startsWith(CONTENT_ENDPOINT)) return null;
	const queryStart = contentUrl.indexOf('?');
	if (queryStart < 0) return null;
	let path: string | null;
	try {
		path = new URLSearchParams(contentUrl.slice(queryStart + 1)).get('path');
	} catch {
		return null;
	}
	if (!path) return null;
	return thumbnailUrl(path, size, modified);
}

// ── Tile fallback ───────────────────────────────────────────────────────────

/**
 * What a tile's `<img>` is currently showing:
 * `thumbnail` → engine-generated square, `original` → the old full-size bytes,
 * `failed` → neither loaded, show the type icon.
 */
export type TileImageStage = 'thumbnail' | 'original' | 'failed';

/** One error event moves the tile one step down, and never back up. */
export function nextImageStage(stage: TileImageStage): TileImageStage {
	return stage === 'thumbnail' ? 'original' : 'failed';
}

/**
 * The `src` for a tile, or `null` when the type icon should be rendered.
 *
 * When the engine served no usable thumbnail URL (a page-specific content URL
 * this module could not parse), the original is used immediately rather than
 * waiting for a request that has no thumbnail form.
 */
export function tileImageSource(
	stage: TileImageStage,
	thumbnail: string | null,
	originalUrl: string
): string | null {
	if (stage === 'failed') return null;
	if (stage === 'thumbnail' && thumbnail !== null) return thumbnail;
	return originalUrl;
}
