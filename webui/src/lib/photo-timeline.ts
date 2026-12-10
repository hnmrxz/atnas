/**
 * Photos / media — the capture-date timeline.
 *
 * The wall used to group by the browse listing's `modified` field, which is the
 * file's **mtime**: a photo copied without `-p`, un-archived from a backup or
 * restored from the recycle bin carries today's date, so a 2019 holiday showed
 * up under "this month". DSM Photos and fnOS group by the date the camera wrote
 * into EXIF, which is what `GET/POST /api/files/photo-info` supplies (see
 * `engine/nasty-engine/src/photo_meta.rs`).
 *
 * Four decisions live here, and none of them needs a browser to check:
 *
 *  1. **Which clock a photo belongs to.** EXIF when the engine says the date came
 *     from EXIF, otherwise the file's own mtime. A photo without EXIF is *not*
 *     dumped into an "unknown" pile: it is grouped under the month of its mtime,
 *     because a file date is still a date, and the alternative — one undated
 *     bucket holding most of a restored library — is less honest about what the
 *     library actually looks like. A photo with **no** date at all (mtime 0, no
 *     EXIF) still cannot be placed in a month, and the wall falls back to a flat
 *     grid for the whole wall, exactly as before: inventing a month would be
 *     worse than saying "some photos have no readable date".
 *
 *  2. **The month of an EXIF date.** EXIF has no timezone: `DateTimeOriginal` is
 *     the wall clock on the camera and the engine hands it back encoded as UTC.
 *     So an EXIF month is read in UTC and an EXIF date is *displayed* in UTC —
 *     the wall shows what the camera recorded, never a time shifted by the
 *     viewer's offset. An mtime is a real instant and is read and displayed in
 *     the viewer's local zone. The two never mix inside one key.
 *
 *  3. **One request for the whole wall.** `/api/files/photo-info/batch` takes up
 *     to `CAPTURE_BATCH_MAX` paths (the wall's image budget) and reads one
 *     bounded header prefix per file. A tile never calls it, so a 200-photo wall
 *     costs one round trip, not 200.
 *
 *  4. **Honest labelling.** Every photo's metadata carries the `source` the
 *     engine reported, and its month heading says how many photos in that month
 *     fell back to the file time. Nothing on screen claims an EXIF date the file
 *     did not have.
 */

import { formatComponents } from './format';
import { i18n, type Locale } from './i18n/i18n.svelte';
import {
	photoMonthKey,
	photoPath,
	type PhotoImage,
	type PhotoMonthGroup,
	type PhotoWall
} from './photos';

// ── The engine contract ─────────────────────────────────────────────────────

/** Single-image lookup; the wall uses the batch form below. */
export const CAPTURE_INFO_ENDPOINT = '/api/files/photo-info';
/** One round trip for a whole wall (the route the wall actually calls). */
export const CAPTURE_BATCH_ENDPOINT = '/api/files/photo-info/batch';

/**
 * Paths per batch call. Must match `MAX_PATHS_PER_CALL` in
 * `engine/nasty-engine/src/photo_meta.rs`; it is also the wall's image budget
 * (`PHOTO_SCAN_BUDGET.maxImages`), so one wall load is one call.
 */
export const CAPTURE_BATCH_MAX = 200;

/**
 * Header bytes the engine reads per file (must match `HEADER_PREFIX_BYTES`).
 * Shown to the operator, because it is what makes "no EXIF" possible on an
 * exotic file whose metadata sits after the prefix.
 */
export const CAPTURE_PREFIX_BYTES = 256 * 1024;

/** Which clock a date came from. Never inferred on this side. */
export type CaptureSource = 'exif' | 'mtime';

/** One image's metadata, as `/api/files/photo-info` returns it. */
export interface PhotoCapture {
	/** Display path under /fs (or `@external/…`), the key this map is built on. */
	path: string;
	source: CaptureSource;
	/**
	 * Epoch seconds. `source: 'exif'` means the camera's wall clock encoded as
	 * UTC (EXIF has no zone); `source: 'mtime'` is a real instant.
	 */
	capturedAt: number;
	cameraMake: string | null;
	cameraModel: string | null;
	/** EXIF orientation 1..=8, 0 when unknown. */
	orientation: number;
	/** Pixel size from the container header, 0 when unreadable. */
	width: number;
	height: number;
	/** The file is larger than `CAPTURE_PREFIX_BYTES`. */
	prefixTruncated: boolean;
}

/** What one batch call answered: the metadata plus the bounds that applied. */
export interface CaptureBatch {
	/** Keyed by `path`, which is what `photoPath()` produces. */
	captures: Map<string, PhotoCapture>;
	/** Paths the engine was asked for. */
	requested: number;
	/** Paths it accepted per call (`CAPTURE_BATCH_MAX`). */
	limit: number;
	/** Paths it did **not** look at, because the request exceeded the limit. */
	truncated: number;
}

function objectOf(value: unknown): Record<string, unknown> | null {
	return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function finiteNumber(value: unknown, fallback = 0): number {
	return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function textOf(value: unknown): string | null {
	return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Read one `photo-info` entry, or `null` when it is not usable.
 *
 * An entry carrying `error` is skipped on purpose: the listing already knows the
 * file's mtime, so a failed lookup degrades to "the date came from the file" —
 * the truth — instead of dropping the photo from the wall.
 */
export function captureFromEntry(payload: unknown): PhotoCapture | null {
	const entry = objectOf(payload);
	if (!entry) return null;
	const path = textOf(entry.path);
	if (!path) return null;
	if (textOf(entry.error) !== null) return null;
	const source: CaptureSource = entry.source === 'exif' ? 'exif' : 'mtime';
	const orientation = finiteNumber(entry.orientation, 0);
	return {
		path,
		source,
		capturedAt: finiteNumber(entry.capturedAt, 0),
		cameraMake: textOf(entry.cameraMake),
		cameraModel: textOf(entry.cameraModel),
		orientation: orientation >= 1 && orientation <= 8 ? Math.trunc(orientation) : 0,
		width: Math.max(0, Math.trunc(finiteNumber(entry.width, 0))),
		height: Math.max(0, Math.trunc(finiteNumber(entry.height, 0))),
		prefixTruncated: entry.prefixTruncated === true
	};
}

/**
 * Parse a `/api/files/photo-info/batch` response.
 *
 * The bounds are read back out of the payload rather than assumed, so the page
 * can say "N photos were not looked up" from the engine's own numbers.
 */
export function readCaptureBatch(payload: unknown): CaptureBatch {
	const body = objectOf(payload);
	const captures = new Map<string, PhotoCapture>();
	const rows = Array.isArray(body?.photos) ? body.photos : [];
	for (const row of rows) {
		const capture = captureFromEntry(row);
		if (capture) captures.set(capture.path, capture);
	}
	return {
		captures,
		requested: Math.max(0, Math.trunc(finiteNumber(body?.requested, rows.length))),
		limit: Math.max(1, Math.trunc(finiteNumber(body?.limit, CAPTURE_BATCH_MAX))),
		truncated: Math.max(0, Math.trunc(finiteNumber(body?.truncated, 0)))
	};
}

// ── The timeline ────────────────────────────────────────────────────────────

/** One month in the rail: where it starts and how big it is. */
export interface PhotoTimelineEntry {
	/** `YYYY-MM`, the same key the group carries. */
	key: string;
	/** Index of the group's first image in the wall's flat order. */
	start: number;
	count: number;
}

/**
 * A month group plus how its dates were obtained.
 *
 * Optional members keep a plain `PhotoWall` (the mtime-only shape from
 * `$lib/photos`) assignable to this type, so the wall renders either.
 */
export interface PhotoTimelineGroup extends PhotoMonthGroup {
	/** Photos in this month whose month came from EXIF. */
	fromExif?: number;
	/** Photos in this month whose month came from the file's mtime. */
	fromMtime?: number;
}

/** What `buildPhotoTimeline` returns: the wall plus its rail and its tally. */
export interface PhotoTimeline extends PhotoWall {
	groups: PhotoTimelineGroup[];
	/** Months in display order; derived from `groups` when absent. */
	rail?: PhotoTimelineEntry[];
	/** Photos grouped by EXIF in total. */
	fromExif?: number;
	/** Photos grouped by the file's mtime in total. */
	fromMtime?: number;
	/** Photos with no date at all (0 in grouped mode). */
	undated?: number;
}

/** `YYYY-MM` of an instant read in UTC — the zone an EXIF date lives in. */
export function utcMonthKey(epochSeconds: number): string {
	const date = new Date(epochSeconds * 1000);
	return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** The month key a photo belongs to, or `null` when it has no date at all. */
export function monthOf(image: PhotoImage, capture: PhotoCapture | null): string | null {
	if (capture && capture.source === 'exif' && capture.capturedAt > 0) {
		return utcMonthKey(capture.capturedAt);
	}
	if (image.modified > 0) return photoMonthKey(image.modified);
	return null;
}

/**
 * The timestamp a photo is sorted and labelled by, with the clock it came from.
 *
 * The wall orders newest-first inside a month; an EXIF wall clock is compared as
 * UTC, so a photo dated by its file time can sit a few hours off relative to a
 * camera photo in the same month. The month and the label are what must be
 * right, and the lightbox states which source each photo used.
 */
export function captureOrder(
	image: PhotoImage,
	capture: PhotoCapture | null
): { epoch: number; source: CaptureSource } | null {
	if (capture && capture.source === 'exif' && capture.capturedAt > 0) {
		return { epoch: capture.capturedAt, source: 'exif' };
	}
	if (image.modified > 0) return { epoch: image.modified, source: 'mtime' };
	return null;
}

function compareNames(a: PhotoImage, b: PhotoImage): number {
	return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
}

/**
 * Turn the scanned images plus their metadata into the wall.
 *
 * Grouped mode: months newest first, photos inside a month newest first. Flat
 * mode is reserved for the one case that genuinely cannot be grouped — a photo
 * with no EXIF date **and** no readable mtime — and the page says why.
 */
export function buildPhotoTimeline(
	images: readonly PhotoImage[],
	captures: ReadonlyMap<string, PhotoCapture> | null
): PhotoTimeline {
	if (images.length === 0) {
		return { mode: 'grouped', images: [], groups: [], rail: [], fromExif: 0, fromMtime: 0, undated: 0 };
	}

	let fromExif = 0;
	let fromMtime = 0;
	const dated: {
		image: PhotoImage;
		key: string;
		order: { epoch: number; source: CaptureSource };
	}[] = [];
	const undated: PhotoImage[] = [];
	for (const image of images) {
		const capture = captures?.get(photoPath(image)) ?? null;
		const order = captureOrder(image, capture);
		const key = monthOf(image, capture);
		if (!order || key === null) {
			// No EXIF date and no readable mtime: this photo cannot be placed.
			undated.push(image);
			continue;
		}
		if (order.source === 'exif') fromExif += 1;
		else fromMtime += 1;
		dated.push({ image, key, order });
	}

	dated.sort(
		(a, b) => b.order.epoch - a.order.epoch || compareNames(a.image, b.image)
	);

	if (undated.length > 0) {
		// No month headings at all: a photo with neither an EXIF date nor an
		// mtime cannot be placed, and inventing a month would be worse.
		return {
			mode: 'flat',
			images: [
				...dated.map((row) => row.image),
				...[...undated].sort(compareNames)
			],
			groups: [],
			rail: [],
			fromExif,
			fromMtime,
			undated: undated.length
		};
	}

	const buckets = new Map<string, typeof dated>();
	for (const row of dated) {
		const bucket = buckets.get(row.key);
		if (bucket) bucket.push(row);
		else buckets.set(row.key, [row]);
	}

	const groups: PhotoTimelineGroup[] = [];
	const rail: PhotoTimelineEntry[] = [];
	let start = 0;
	// `YYYY-MM` sorts lexicographically in calendar order, so reversing it is
	// "newest month first" without parsing the key again. Sorting the keys (not
	// the first-seen order) keeps the months in order even when an EXIF and an
	// mtime photo in adjacent months sort a few hours across the boundary.
	for (const key of [...buckets.keys()].sort((a, b) => b.localeCompare(a))) {
		const bucket = buckets.get(key) ?? [];
		const group: PhotoTimelineGroup = {
			key,
			start,
			images: bucket.map((row) => row.image),
			fromExif: bucket.filter((row) => row.order.source === 'exif').length,
			fromMtime: bucket.filter((row) => row.order.source === 'mtime').length
		};
		groups.push(group);
		rail.push({ key, start, count: group.images.length });
		start += group.images.length;
	}

	return {
		mode: 'grouped',
		images: groups.flatMap((group) => group.images),
		groups,
		rail,
		fromExif,
		fromMtime,
		undated: 0
	};
}

/** The rail for a wall: its own index, or one derived from the groups. */
export function timelineRail(wall: PhotoTimeline): PhotoTimelineEntry[] {
	if (wall.rail) return wall.rail;
	let start = 0;
	return wall.groups.map((group) => {
		const entry = { key: group.key, start, count: group.images.length };
		start += group.images.length;
		return entry;
	});
}

// ── Metadata labels ─────────────────────────────────────────────────────────

/**
 * A capture date in the zone its clock belongs to.
 *
 * EXIF → UTC (the camera's wall clock, unshifted). mtime → the viewer's local
 * zone (a real instant). An unknown date is an empty string, never `Invalid
 * Date` and never 1 January 1970.
 */
export function formatCaptureDate(
	capture: PhotoCapture | null,
	modified: number,
	locale?: Locale
): string {
	const fromExif = capture !== null && capture.source === 'exif' && capture.capturedAt > 0;
	const epoch = fromExif
		? (capture?.capturedAt ?? 0)
		: Number.isFinite(modified) && modified > 0
			? modified
			: 0;
	if (epoch <= 0) return '';
	return formatComponents(
		epoch * 1000,
		{
			year: 'numeric',
			month: 'short',
			day: 'numeric',
			hour: '2-digit',
			minute: '2-digit',
			...(fromExif ? { timeZone: 'utc' } : {})
		},
		locale
	);
}

/**
 * `Canon EOS R6` from make + model, without the duplication cameras often emit.
 *
 * Plenty of bodies write `Make = Canon` and `Model = Canon EOS R6`, which would
 * read "Canon Canon EOS R6"; the redundant prefix is dropped when the model
 * already carries it.
 */
export function formatCamera(make: string | null, model: string | null): string {
	const brand = (make ?? '').trim();
	const body = (model ?? '').trim();
	if (!brand) return body;
	if (!body) return brand;
	// Cameras commonly write `Make = "Canon"` and `Model = "Canon EOS R6"`; the
	// longer of the two already contains the brand, so printing both would read
	// "Canon Canon EOS R6".
	return body.toLowerCase().startsWith(brand.toLowerCase()) ? body : `${brand} ${body}`;
}

/** `4032 × 3024` (multiplication sign, no separators), or '' when unknown. */
export function formatDimensions(width: number, height: number): string {
	if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return '';
	return `${Math.trunc(width)} × ${Math.trunc(height)}`;
}

/**
 * A phrase for EXIF orientation 1..=8, or '' for upright/unknown.
 *
 * Orientation 1 needs no label (the thumbnail is already upright), and only a
 * quarter turn and the 180° flip are worth words; the transposed cases (5, 7)
 * are reported as mirrored rather than claiming a rotation this code cannot
 * verify from the tag alone.
 */
export function orientationLabel(orientation: number): string {
	switch (orientation) {
		case 2:
		case 4:
		case 5:
		case 7:
			return i18n.t('photos.metadata.mirrored');
		case 3:
			return i18n.t('photos.metadata.rotated180');
		case 6:
			return i18n.t('photos.metadata.rotatedCw', { degrees: 90 });
		case 8:
			return i18n.t('photos.metadata.rotatedCcw', { degrees: 90 });
		default:
			return '';
	}
}

/** Which metadata rows exist, so the component styles them without parsing text. */
export type PhotoMetadataKey = 'date' | 'source' | 'camera' | 'dimensions' | 'orientation';

/** One labelled row in the lightbox. `label` and `value` are already localised. */
export interface PhotoMetadataLine {
	key: PhotoMetadataKey;
	label: string;
	value: string;
}

/**
 * The metadata rows for one photo: date, where the date came from, camera,
 * dimensions and rotation — each present only when the file really has it.
 *
 * The source row is always present. That is the point of the whole feature: the
 * viewer must never present a file's mtime as if the camera had recorded it.
 */
export function photoMetadataLines(
	image: PhotoImage,
	capture: PhotoCapture | null,
	locale?: Locale
): PhotoMetadataLine[] {
	const lines: PhotoMetadataLine[] = [];
	const date = formatCaptureDate(capture, image.modified, locale);
	lines.push({
		key: 'date',
		label: i18n.t('photos.metadata.date'),
		value: date || i18n.t('photos.metadata.unknown')
	});
	const fromExif = capture !== null && capture.source === 'exif' && capture.capturedAt > 0;
	lines.push({
		key: 'source',
		label: i18n.t('photos.metadata.source'),
		value: i18n.t(fromExif ? 'photos.metadata.fromExif' : 'photos.metadata.fromMtime')
	});
	const camera = formatCamera(capture?.cameraMake ?? null, capture?.cameraModel ?? null);
	if (camera) {
		lines.push({ key: 'camera', label: i18n.t('photos.metadata.camera'), value: camera });
	}
	const dimensions = formatDimensions(capture?.width ?? 0, capture?.height ?? 0);
	if (dimensions) {
		lines.push({
			key: 'dimensions',
			label: i18n.t('photos.metadata.dimensions'),
			value: dimensions
		});
	}
	const rotation = orientationLabel(capture?.orientation ?? 0);
	if (rotation) {
		lines.push({ key: 'orientation', label: i18n.t('photos.metadata.orientation'), value: rotation });
	}
	return lines;
}
