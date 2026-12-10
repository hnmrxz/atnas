import { describe, expect, it } from 'vitest';
import type { FileEntry } from './files-view';
import {
	PHOTO_SCAN_BUDGET,
	buildPhotoWall,
	clampLightboxIndex,
	dedupeImages,
	isImageEntry,
	lightboxStep,
	photoContentUrl,
	photoMonthKey,
	photoMonthLabel,
	photoPath,
	scanBatchSize,
	scanCanDescend,
	scanEntersDirectory,
	scanWithinBudget,
	type PhotoImage
} from './photos';

// Everything in `$lib/photos` is pure, so this file proves the three decisions
// the page must not get wrong: what counts as an image, how the bounded scan
// spends its budget, and how a month wall is ordered (including the fallback
// when a timestamp is missing). The page itself is rendered server-side in
// `photos.page.test.ts`; nothing here needs a browser.

function entry(name: string, over: Partial<FileEntry> = {}): FileEntry {
	return { name, is_dir: false, size: 1024, modified: 0, ...over };
}

function image(dir: string, name: string, modified: number): PhotoImage {
	return { ...entry(name, { modified }), dir };
}

/**
 * Epoch seconds for a local wall-clock instant.
 *
 * Local constructors on both sides (here and in `photoMonthKey`) make the month
 * assertions independent of the machine's timezone: the test and the code agree
 * on what "March 2024" means without pinning a TZ.
 */
function epoch(year: number, month: number, day: number): number {
	return Math.floor(new Date(year, month - 1, day, 12).getTime() / 1000);
}

describe('photos: what is an image', () => {
	it('accepts the formats a NAS actually stores', () => {
		for (const name of ['a.jpg', 'b.JPEG', 'c.png', 'd.gif', 'e.webp', 'f.svg', 'g.bmp', 'h.avif', 'i.ico']) {
			expect(isImageEntry(entry(name)), name).toBe(true);
		}
	});

	it('rejects directories and non-images, including a directory named .jpg', () => {
		expect(isImageEntry(entry('holiday.jpg', { is_dir: true }))).toBe(false);
		for (const name of ['clip.mp4', 'manual.pdf', 'song.flac', 'notes.txt', 'blob.bin', 'noext']) {
			expect(isImageEntry(entry(name)), name).toBe(false);
		}
	});
});

describe('photos: content URL', () => {
	it('builds the existing content endpoint, encoded per segment', () => {
		const root = image('', 'photo one.jpg', 1);
		expect(photoPath(root)).toBe('photo one.jpg');
		expect(photoContentUrl(root)).toBe('/api/files/content?path=photo%20one.jpg');

		const nested = image('tank/media/2024', 'sunset #2.png', 1);
		expect(photoPath(nested)).toBe('tank/media/2024/sunset #2.png');
		// The whole path is one query parameter, so slashes and '#' are encoded and
		// the engine receives exactly the path it listed.
		expect(photoContentUrl(nested)).toBe(
			'/api/files/content?path=tank%2Fmedia%2F2024%2Fsunset%20%232.png'
		);
	});
});

describe('photos: bounded scan budget', () => {
	it('caps a batch at the concurrency limit', () => {
		expect(scanBatchSize(10, { dirsListed: 0, imagesFound: 0 })).toBe(
			PHOTO_SCAN_BUDGET.maxConcurrent
		);
	});

	it('never fetches more than is queued', () => {
		expect(scanBatchSize(2, { dirsListed: 0, imagesFound: 0 })).toBe(2);
		expect(scanBatchSize(1, { dirsListed: 0, imagesFound: 0 })).toBe(1);
		expect(scanBatchSize(0, { dirsListed: 0, imagesFound: 0 })).toBe(0);
	});

	it('spends the remaining directory budget instead of overshooting it', () => {
		const nearlySpent = PHOTO_SCAN_BUDGET.maxDirs - 1;
		expect(scanBatchSize(10, { dirsListed: nearlySpent, imagesFound: 0 })).toBe(1);
		expect(scanBatchSize(10, { dirsListed: PHOTO_SCAN_BUDGET.maxDirs, imagesFound: 0 })).toBe(0);
	});

	it('stops the moment either cap is reached', () => {
		expect(scanWithinBudget({ dirsListed: 0, imagesFound: 0 })).toBe(true);
		expect(
			scanWithinBudget({ dirsListed: PHOTO_SCAN_BUDGET.maxDirs, imagesFound: 0 })
		).toBe(false);
		expect(
			scanWithinBudget({ dirsListed: 0, imagesFound: PHOTO_SCAN_BUDGET.maxImages })
		).toBe(false);
		// The image cap alone stops the walk, even with listings left to spend.
		expect(
			scanBatchSize(10, { dirsListed: 0, imagesFound: PHOTO_SCAN_BUDGET.maxImages })
		).toBe(0);
	});

	it('never returns a negative batch when the budget is already exceeded', () => {
		expect(
			scanBatchSize(10, { dirsListed: PHOTO_SCAN_BUDGET.maxDirs + 5, imagesFound: 0 })
		).toBe(0);
	});

	it('descends only within the depth limit', () => {
		// The picked root is listed at depth 0; its children are depth 1.
		for (let depth = 0; depth < PHOTO_SCAN_BUDGET.maxDepth; depth += 1) {
			expect(scanCanDescend(depth), `depth ${depth}`).toBe(true);
		}
		expect(scanCanDescend(PHOTO_SCAN_BUDGET.maxDepth)).toBe(false);
		expect(scanCanDescend(PHOTO_SCAN_BUDGET.maxDepth + 1)).toBe(false);
	});

	it('skips app state, vendor thumbnails and recycle bins', () => {
		for (const name of ['.thumbnails', '.Trash-1000', '@eaDir', '@tmp', '#recycle', '#snapshot']) {
			expect(scanEntersDirectory(name), name).toBe(false);
		}
		for (const name of ['photos', '2024', 'Family', 'raw-photos']) {
			expect(scanEntersDirectory(name), name).toBe(true);
		}
	});

	it('deduplicates by path while keeping scan order', () => {
		const a = image('tank', 'a.jpg', 10);
		const b = image('tank/sub', 'a.jpg', 20);
		const merged = dedupeImages([a, b, image('tank', 'a.jpg', 30)]);
		expect(merged.map(photoPath)).toEqual(['tank/a.jpg', 'tank/sub/a.jpg']);
		// First occurrence wins, so a re-listed directory cannot reshuffle the wall.
		expect(merged[0].modified).toBe(10);
	});
});

describe('photos: month grouping', () => {
	it('derives the local month of a timestamp', () => {
		expect(photoMonthKey(epoch(2024, 3, 15))).toBe('2024-03');
		expect(photoMonthKey(epoch(2023, 12, 31))).toBe('2023-12');
		expect(photoMonthKey(epoch(2024, 1, 1))).toBe('2024-01');
	});

	it('labels a month in the requested language', () => {
		expect(photoMonthLabel('2024-03', 'en')).toBe('March 2024');
		const zh = photoMonthLabel('2024-03', 'zh-CN');
		expect(zh).toContain('2024');
		expect(zh).toContain('3月');
		expect(zh).not.toContain('March');
	});

	it('groups by month, newest month first, newest image first', () => {
		const marchLate = image('tank', 'late.jpg', epoch(2024, 3, 20));
		const marchEarly = image('tank', 'early.jpg', epoch(2024, 3, 5));
		const january = image('tank', 'jan.jpg', epoch(2024, 1, 10));
		const december = image('tank', 'dec.jpg', epoch(2023, 12, 1));

		const wall = buildPhotoWall([january, marchEarly, december, marchLate]);

		expect(wall.mode).toBe('grouped');
		expect(wall.groups.map((group) => group.key)).toEqual(['2024-03', '2024-01', '2023-12']);
		expect(wall.groups[0].images.map((image) => image.name)).toEqual(['late.jpg', 'early.jpg']);
		expect(wall.images.map((image) => image.name)).toEqual([
			'late.jpg',
			'early.jpg',
			'jan.jpg',
			'dec.jpg'
		]);
	});

	it('stores each group start offset into the flat order', () => {
		const wall = buildPhotoWall([
			image('tank', 'm1.jpg', epoch(2024, 3, 1)),
			image('tank', 'm2.jpg', epoch(2024, 3, 2)),
			image('tank', 'f1.jpg', epoch(2024, 2, 1))
		]);
		expect(wall.groups.map((group) => group.start)).toEqual([0, 2]);
		// The offset is what the tile uses to open the lightbox at the right place.
		for (const group of wall.groups) {
			expect(wall.images[group.start]).toBe(group.images[0]);
		}
		// Concatenating the groups reproduces the flat display order exactly.
		expect(wall.groups.flatMap((group) => group.images)).toEqual(wall.images);
	});

	it('falls back to a flat grid when ANY image has no timestamp', () => {
		const dated = image('tank', 'a.jpg', epoch(2024, 3, 20));
		const dated2 = image('tank', 'b.jpg', epoch(2024, 3, 10));
		const undated = image('tank', 'c.jpg', 0);

		const wall = buildPhotoWall([dated, dated2, undated]);

		// No month headings at all: a 0 from the browse API is "unknown", and
		// inventing January 1970 would be worse than a flat grid.
		expect(wall.mode).toBe('flat');
		expect(wall.groups).toEqual([]);
		// Dated images keep their useful order; undated ones follow.
		expect(wall.images.map((image) => image.name)).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
	});

	it('treats a negative or zero timestamp as unknown', () => {
		const wall = buildPhotoWall([
			image('tank', 'z.jpg', -5),
			image('tank', 'y.jpg', epoch(2024, 3, 1))
		]);
		expect(wall.mode).toBe('flat');
		expect(wall.images.map((image) => image.name)).toEqual(['y.jpg', 'z.jpg']);
	});

	it('has nothing to group when the scan found nothing', () => {
		expect(buildPhotoWall([])).toEqual({ mode: 'grouped', images: [], groups: [] });
	});

	it('breaks timestamp ties by natural name order', () => {
		const stamp = epoch(2024, 3, 1);
		const wall = buildPhotoWall([
			image('tank', 'img10.jpg', stamp),
			image('tank', 'img2.jpg', stamp)
		]);
		expect(wall.images.map((image) => image.name)).toEqual(['img2.jpg', 'img10.jpg']);
	});
});

describe('photos: lightbox index', () => {
	it('clamps direct positions into range', () => {
		expect(clampLightboxIndex(5, 3)).toBe(2);
		expect(clampLightboxIndex(-2, 3)).toBe(0);
		expect(clampLightboxIndex(1.9, 3)).toBe(1);
		// Nothing to show: -1 means "closed", never "index 0 of nothing".
		expect(clampLightboxIndex(0, 0)).toBe(-1);
		expect(clampLightboxIndex(3, -1)).toBe(-1);
		// A stale/NaN index must not blank the dialog.
		expect(clampLightboxIndex(Number.NaN, 3)).toBe(0);
	});

	it('wraps in both directions', () => {
		expect(lightboxStep(0, 1, 3)).toBe(1);
		expect(lightboxStep(1, 1, 3)).toBe(2);
		expect(lightboxStep(2, 1, 3)).toBe(0);
		expect(lightboxStep(0, -1, 3)).toBe(2);
		expect(lightboxStep(1, -1, 3)).toBe(0);
		expect(lightboxStep(2, -1, 3)).toBe(1);
	});

	it('hands multi-step jumps the wrapped position', () => {
		expect(lightboxStep(0, 5, 3)).toBe(2);
		expect(lightboxStep(1, -5, 3)).toBe(2);
		expect(lightboxStep(0, 0, 3)).toBe(0);
	});

	it('stays put with a single image and closes with none', () => {
		expect(lightboxStep(0, 1, 1)).toBe(0);
		expect(lightboxStep(0, -1, 1)).toBe(0);
		expect(lightboxStep(0, 1, 0)).toBe(-1);
		expect(lightboxStep(Number.NaN, 1, 3)).toBe(0);
	});
});
