import { describe, expect, it } from 'vitest';
import {
	THUMBNAIL_ENDPOINT,
	THUMBNAIL_SIZES,
	THUMBNAIL_SIZE,
	isThumbnailSize,
	nextImageStage,
	thumbnailFromContentUrl,
	thumbnailUrl,
	tileImageSource,
	type TileImageStage
} from './thumbnails';

// The Photos wall and the Files grid share one URL/fallback vocabulary; these
// are the assertions a browser cannot make for us.

describe('thumbnail URLs', () => {
	it('targets the engine thumbnail route with the path and size', () => {
		expect(thumbnailUrl('tank/photos/sunset.jpg', 256)).toBe(
			'/api/files/thumbnail?path=tank%2Fphotos%2Fsunset.jpg&size=256'
		);
		// Same encoding idiom as the content URL: spaces, `#`, `&` survive.
		expect(thumbnailUrl('tank/a #1&b.jpg', 128)).toBe(
			'/api/files/thumbnail?path=tank%2Fa%20%231%26b.jpg&size=128'
		);
		expect(thumbnailUrl('tank/a.jpg')).toBe(
			'/api/files/thumbnail?path=tank%2Fa.jpg&size=256'
		);
	});

	it('adds the modification-time hint only when there is one', () => {
		expect(thumbnailUrl('tank/a.jpg', 128, 1_700_000_000)).toBe(
			'/api/files/thumbnail?path=tank%2Fa.jpg&size=128&v=1700000000'
		);
		expect(thumbnailUrl('tank/a.jpg', 128, 0)).not.toContain('v=');
		expect(thumbnailUrl('tank/a.jpg', 128, Number.NaN)).not.toContain('v=');
		// Fractional seconds are truncated, not rounded into another instant.
		expect(thumbnailUrl('tank/a.jpg', 128, 1_700_000_000.9)).toContain('v=1700000000');
	});

	it('only ever asks for a size the engine serves', () => {
		expect(THUMBNAIL_SIZES).toEqual([128, 256, 512]);
		expect(THUMBNAIL_SIZE).toBe(THUMBNAIL_SIZES[1]);
		expect(THUMBNAIL_ENDPOINT).toBe('/api/files/thumbnail');
		for (const size of THUMBNAIL_SIZES) expect(isThumbnailSize(size)).toBe(true);
		for (const size of [0, 100, 1024, 256.5]) expect(isThumbnailSize(size)).toBe(false);
	});

	it('derives the thumbnail URL from the page-built content URL', () => {
		expect(thumbnailFromContentUrl('/api/files/content?path=photo%20one.jpg', 256)).toBe(
			'/api/files/thumbnail?path=photo%20one.jpg&size=256'
		);
		expect(
			thumbnailFromContentUrl('/api/files/content?path=tank%2Fa.jpg', 512, 1_700_000_000)
		).toBe('/api/files/thumbnail?path=tank%2Fa.jpg&size=512&v=1700000000');
		// A `+` in the original percent-encoded name must come back as a `+`.
		expect(thumbnailFromContentUrl('/api/files/content?path=a%2Bb.jpg', 128)).toBe(
			'/api/files/thumbnail?path=a%2Bb.jpg&size=128'
		);
	});

	it('returns null for URLs it does not understand, so the tile uses the original', () => {
		for (const url of [
			'/api/other/content?path=a.jpg',
			'/api/files/content',
			'/api/files/content?',
			'/api/files/content?path=',
			''
		]) {
			expect(thumbnailFromContentUrl(url, 256), url).toBeNull();
		}
	});
});

describe('tile fallback', () => {
	it('tries the thumbnail, then the original, then gives up', () => {
		let stage: TileImageStage = 'thumbnail';
		expect(nextImageStage(stage)).toBe('original');
		stage = nextImageStage(stage);
		expect(nextImageStage(stage)).toBe('failed');
		// Never climbs back: another error on the original is final.
		expect(nextImageStage('failed')).toBe('failed');
	});

	it('picks the src for the current stage', () => {
		const thumb = '/api/files/thumbnail?path=a.jpg&size=256';
		const original = '/api/files/content?path=a.jpg';
		expect(tileImageSource('thumbnail', thumb, original)).toBe(thumb);
		expect(tileImageSource('original', thumb, original)).toBe(original);
		expect(tileImageSource('failed', thumb, original)).toBeNull();
	});

	it('uses the original immediately when no thumbnail URL could be built', () => {
		expect(tileImageSource('thumbnail', null, '/api/files/content?path=a.jpg')).toBe(
			'/api/files/content?path=a.jpg'
		);
	});
});
