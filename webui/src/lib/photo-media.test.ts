import { beforeEach, describe, expect, it } from 'vitest';
import { i18n } from './i18n/i18n.svelte';
import {
	PLAYABLE_VIDEO_EXTS,
	formatVideoDuration,
	isMediaEntry,
	isPlayableVideoName,
	lightboxKeyAction,
	nextTileImageStage,
	photoMediaKind,
	photoTilePlan,
	videoMetadataFrom,
	videoMetadataLines,
	type PhotoMediaKind
} from './photo-media';
import { buildPhotoTimeline, type PhotoCapture } from './photo-timeline';
import { photoContentUrl, photoPath, type PhotoImage } from './photos';
import { THUMBNAIL_SIZE, thumbnailUrl, tileImageSource } from './thumbnails';

// The video half of the photos wall, proven without a browser.
//
// What this CAN prove: which filenames the wall offers as video (and which it
// refuses, including a name with no extension and a name whose extension lies
// about the contents), what a tile of each kind asks for — in particular that a
// video tile requests a POSTER through the thumbnail route and that no stage of
// its fallback chain can ever point an `<img>` at the video itself — that videos
// group by their file-time month exactly like an image without EXIF, how a
// player time is formatted, and the whole lightbox keyboard map.
//
// What it CANNOT prove, and a browser with real video files is still needed for:
// that a given MP4/MOV actually decodes in a given browser, that the engine's
// ffmpeg really produced a frame (its argv and failure modes are asserted in
// `engine/atnas-engine/src/thumbnail.rs`), that Range seeking works against the
// engine, and that `loadedmetadata` really fires with the values
// `videoMetadataFrom` expects.

beforeEach(() => {
	i18n.set('en');
});

function image(dir: string, name: string, modified: number, size = 4096): PhotoImage {
	return { name, dir, is_dir: false, size, modified };
}

/** Epoch seconds for a local wall-clock instant (what an mtime is). */
function localEpoch(year: number, month: number, day: number): number {
	return Math.floor(new Date(year, month - 1, day, 12).getTime() / 1000);
}

/** Epoch seconds for a UTC instant (what an EXIF wall clock is reported as). */
function utcEpoch(year: number, month: number, day: number): number {
	return Math.floor(Date.UTC(year, month - 1, day, 12) / 1000);
}

describe('photo media: which files the wall offers as video', () => {
	it('accepts the containers browsers can actually decode', () => {
		for (const name of ['clip.mp4', 'BEACH.MOV', 'a.m4v', 'b.webm', 'holiday.jpg.mp4']) {
			expect(isPlayableVideoName(name), name).toBe(true);
		}
		// The set itself, pinned: adding a format is a decision, not a typo fix.
		expect([...PLAYABLE_VIDEO_EXTS].sort()).toEqual(['m4v', 'mov', 'mp4', 'webm']);
	});

	it('refuses containers no browser plays, even though the Files page calls them video', () => {
		// `fileCategory` says 'video' for all of these; the wall is stricter because
		// a tile that opens a player showing "cannot play this" is worse than none.
		for (const name of ['record.mkv', 'old.avi', 'theora.ogv']) {
			expect(isPlayableVideoName(name), name).toBe(false);
			expect(photoMediaKind(name), name).toBe('other');
		}
	});

	it('classifies by the last extension only, case-insensitively', () => {
		expect(photoMediaKind('clip.MP4')).toBe('video');
		expect(photoMediaKind('photo.JPEG')).toBe('image');
		// A misleading name: the last extension wins, so this is an image whose
		// earlier segments merely look like video.
		expect(photoMediaKind('clip.mp4.jpg')).toBe('image');
		// ...and this one is a video for the same reason.
		expect(photoMediaKind('holiday.jpg.mp4')).toBe('video');
	});

	it('is "other" for a file with no extension, a bare dot or an unrelated type', () => {
		for (const name of ['movie', 'holiday.', 'notes.txt', 'archive.tar.gz', 'manual.pdf']) {
			expect(photoMediaKind(name), name).toBe('other');
		}
	});

	it('admits images and playable videos as wall entries, and nothing else', () => {
		expect(isMediaEntry(image('tank', 'sunset.jpg', 1))).toBe(true);
		expect(isMediaEntry(image('tank', 'clip.mp4', 1))).toBe(true);
		expect(isMediaEntry(image('tank', 'clip.mkv', 1))).toBe(false);
		expect(isMediaEntry(image('tank', 'song.flac', 1))).toBe(false);
		// A directory is never a media entry, even when named like one.
		expect(isMediaEntry({ ...image('tank', 'holiday.mp4', 1), is_dir: true })).toBe(false);
		// Same rule the image predicate already enforces for a directory named .jpg.
		expect(isMediaEntry({ ...image('tank', 'holiday.jpg', 1), is_dir: true })).toBe(false);
	});
});

describe('photo media: what one tile draws', () => {
	it('asks for a poster for a video, and never falls back to the video bytes', () => {
		const plan = photoTilePlan('video');
		// The engine's thumbnail route answers a video path with a real frame, so
		// the tile requests one exactly like an image does.
		expect(plan.usesThumbnail).toBe(true);
		expect(plan.showsPlayAffordance).toBe(true);
		expect(plan.showsFileLine).toBe(true);
		// The fake-poster guard: on error, the chain may not retry the ORIGINAL,
		// which for a video is the video itself.
		expect(plan.fallsBackToOriginal).toBe(false);
	});

	it('keeps an image on the thumbnail chain it already had, original included', () => {
		const plan = photoTilePlan('image');
		expect(plan.usesThumbnail).toBe(true);
		expect(plan.showsPlayAffordance).toBe(false);
		expect(plan.showsFileLine).toBe(false);
		expect(plan.fallsBackToOriginal).toBe(true);
	});

	it('answers "other" with an icon tile that requests nothing', () => {
		const plan = photoTilePlan('other');
		expect(plan.usesThumbnail).toBe(false);
		expect(plan.showsPlayAffordance).toBe(false);
		expect(plan.showsFileLine).toBe(true);
		expect(plan.fallsBackToOriginal).toBe(false);
	});

	it('never mounts a <video> per tile, for any kind', () => {
		// The cost decision, asserted: `preload="metadata"` on 200 tiles would be
		// 200 Range requests and 200 partial downloads for the wall. Metadata is
		// read for the one video the user opens, in the lightbox.
		for (const kind of ['image', 'video', 'other'] as PhotoMediaKind[]) {
			expect(photoTilePlan(kind).usesInlineVideoElement, kind).toBe(false);
		}
	});
});

describe('photo media: the tile fallback chain never fakes a video poster', () => {
	// The original-bytes URL a sloppy tile would use as a "poster".
	const clip = image('tank', 'beach clip.mp4', 1700000000);
	const videoUrl = photoContentUrl(clip);
	const posterUrl = thumbnailUrl(photoPath(clip), THUMBNAIL_SIZE, clip.modified);

	it('walks thumbnail -> icon for a video, skipping the original', () => {
		const plan = photoTilePlan('video');
		const first = nextTileImageStage(plan, 'thumbnail');
		expect(first).toBe('failed');
		// Whatever stage the tile is in, it never asks for the video's bytes.
		for (const stage of ['thumbnail', 'original', 'failed'] as const) {
			const next = nextTileImageStage(plan, stage);
			expect(tileImageSource(next, posterUrl, videoUrl), `${stage}->${next}`).not.toBe(
				videoUrl
			);
		}
	});

	it('walks the image chain thumbnail -> original -> failed, unchanged', () => {
		const plan = photoTilePlan('image');
		expect(nextTileImageStage(plan, 'thumbnail')).toBe('original');
		expect(nextTileImageStage(plan, 'original')).toBe('failed');
		expect(nextTileImageStage(plan, 'failed')).toBe('failed');
	});

	it('renders the poster from the thumbnail url, never the content url', () => {
		const plan = photoTilePlan('video');
		// The first paint is the poster, through the thumbnail route.
		expect(tileImageSource('thumbnail', posterUrl, videoUrl)).toBe(posterUrl);
		// Once the poster failed, there is no image at all (the badge is the tile).
		expect(
			tileImageSource(nextTileImageStage(plan, 'thumbnail'), posterUrl, videoUrl)
		).toBe(null);
	});
});

describe('photo media: a video groups like a photo without EXIF', () => {
	// The engine's real answer for a video file is `source: 'mtime'` — an MP4 has
	// no EXIF APP1 segment, so `photo_meta::analyze` falls through to the mtime.
	// The wall therefore needs no special case, only a test that says so.
	const restored = image('tank', 'holiday.jpg', localEpoch(2024, 3, 20));
	const takenInJuly = localEpoch(2024, 7, 10);
	const clip = image('tank', 'beach.mp4', localEpoch(2024, 3, 8));
	const winterClip = image('tank', 'snow.mov', localEpoch(2023, 12, 30));

	const captures = new Map<string, PhotoCapture>([
		[
			photoPath(restored),
			{
				path: photoPath(restored),
				source: 'exif',
				capturedAt: utcEpoch(2024, 7, 10),
				cameraMake: 'Canon',
				cameraModel: 'Canon EOS R6',
				orientation: 1,
				width: 4032,
				height: 3024,
				prefixTruncated: false
			}
		]
	]);

	it('puts a video in the month of its file time, beside the photos', () => {
		const wall = buildPhotoTimeline([restored, clip, winterClip], captures);
		expect(wall.mode).toBe('grouped');
		expect(wall.groups.map((group) => group.key)).toEqual(['2024-07', '2024-03', '2023-12']);
		// The EXIF-dated photo really moved to July; the videos did not move.
		expect(wall.groups[0].images.map((item) => item.name)).toEqual(['holiday.jpg']);
		expect(wall.groups[1].images.map((item) => item.name)).toEqual(['beach.mp4']);
		expect(wall.groups[2].images.map((item) => item.name)).toEqual(['snow.mov']);
		// Two items were dated by their file time (both videos), one by EXIF.
		expect(wall.fromExif).toBe(1);
		expect(wall.fromMtime).toBe(2);
		expect(wall.undated).toBe(0);
	});

	it('leaves the flat fallback alone: a video with no readable time is undated', () => {
		const wall = buildPhotoTimeline([clip, image('tank', 'nowhere.mp4', 0)], captures);
		expect(wall.mode).toBe('flat');
		expect(wall.groups).toEqual([]);
		expect(wall.undated).toBe(1);
	});

	it('carries the flat display order through to the tiles', () => {
		const wall = buildPhotoTimeline([winterClip, clip], null);
		// Newest month first, and the video order inside the wall is by capture time.
		expect(wall.images.map((item) => item.name)).toEqual(['beach.mp4', 'snow.mov']);
	});
});

describe('photo media: a player time', () => {
	it('formats minutes and seconds, and hours only when there are hours', () => {
		expect(formatVideoDuration(45)).toBe('0:45');
		expect(formatVideoDuration(63.9)).toBe('1:03');
		expect(formatVideoDuration(600)).toBe('10:00');
		expect(formatVideoDuration(3599)).toBe('59:59');
		expect(formatVideoDuration(3600)).toBe('1:00:00');
		expect(formatVideoDuration(3725)).toBe('1:02:05');
	});

	it('reports nothing for an unknown duration instead of claiming 0:00', () => {
		expect(formatVideoDuration(0)).toBe('');
		expect(formatVideoDuration(-4)).toBe('');
		expect(formatVideoDuration(Number.NaN)).toBe('');
		expect(formatVideoDuration(Number.POSITIVE_INFINITY)).toBe('');
	});
});

describe('photo media: what loadedmetadata is worth', () => {
	it('reads duration and pixel size from a reporting element', () => {
		expect(videoMetadataFrom({ duration: 63.5, videoWidth: 1920, videoHeight: 1080 })).toEqual({
			duration: 63.5,
			width: 1920,
			height: 1080
		});
		// Display dimensions arrive as numbers, but never trust that: truncate.
		expect(
			videoMetadataFrom({ duration: 1, videoWidth: 1919.8, videoHeight: 1079.4 })
		).toEqual({ duration: 1, width: 1919, height: 1079 });
	});

	it('treats an infinite duration as unknown but keeps the dimensions', () => {
		// A MediaRecorder WebM reports Infinity until it is seeked; the pixel size
		// is still real, so the rows say 1920 × 1080 and no duration.
		expect(
			videoMetadataFrom({ duration: Number.POSITIVE_INFINITY, videoWidth: 1920, videoHeight: 1080 })
		).toEqual({ duration: 0, width: 1920, height: 1080 });
	});

	it('is null when the element reported nothing usable', () => {
		expect(videoMetadataFrom({ duration: 0, videoWidth: 0, videoHeight: 0 })).toBe(null);
		expect(
			videoMetadataFrom({ duration: Number.NaN, videoWidth: 0, videoHeight: 1080 })
		).toBe(null);
	});

	it('renders the duration and size rows in both locales', () => {
		const lines = videoMetadataLines({ duration: 63.5, width: 1920, height: 1080 });
		expect(lines.map((line) => line.key)).toEqual(['duration', 'dimensions']);
		expect(lines[0].value).toBe('1:03');
		expect(lines[1].value).toBe('1920 × 1080');
		expect(lines[0].label).toBe('Duration');

		i18n.set('zh-CN');
		const zh = videoMetadataLines({ duration: 3725, width: 3840, height: 2160 });
		expect(zh[0].label).toBe('时长');
		expect(zh[0].value).toBe('1:02:05');
		expect(zh[1].label).toBe('尺寸');
	});

	it('shows only the rows it really has', () => {
		expect(videoMetadataLines({ duration: 0, width: 0, height: 0 })).toEqual([]);
		expect(videoMetadataLines({ duration: 12, width: 0, height: 0 }).map((l) => l.key)).toEqual([
			'duration'
		]);
	});
});

describe('photo media: the lightbox keyboard map', () => {
	const dialog = { isVideo: false, targetIsMedia: false, targetIsButton: false };
	const video = { ...dialog, isVideo: true };

	it('closes on Escape whatever has focus, video included', () => {
		expect(lightboxKeyAction('Escape', dialog)).toBe('close');
		expect(lightboxKeyAction('Escape', video)).toBe('close');
		expect(lightboxKeyAction('Escape', { ...video, targetIsMedia: true })).toBe('close');
		expect(lightboxKeyAction('Escape', { ...video, targetIsButton: true })).toBe('close');
	});

	it('steps the wall with the arrows, exactly as before video support', () => {
		expect(lightboxKeyAction('ArrowLeft', dialog)).toBe('previous');
		expect(lightboxKeyAction('ArrowRight', dialog)).toBe('next');
		expect(lightboxKeyAction('Home', dialog)).toBe('first');
		expect(lightboxKeyAction('End', dialog)).toBe('last');
		// ...and the same on a video whose element is not the event target.
		expect(lightboxKeyAction('ArrowLeft', video)).toBe('previous');
		expect(lightboxKeyAction('ArrowRight', video)).toBe('next');
	});

	it('gives the arrows to the video element while it has focus', () => {
		// Native seek/skip owns them there; hijacking them would fight the controls
		// the user is looking at.
		const focused = { ...video, targetIsMedia: true };
		expect(lightboxKeyAction('ArrowLeft', focused)).toBe('none');
		expect(lightboxKeyAction('ArrowRight', focused)).toBe('none');
		expect(lightboxKeyAction('Home', focused)).toBe('none');
		expect(lightboxKeyAction('End', focused)).toBe('none');
	});

	it('plays and pauses on Space or K, but only for a video', () => {
		expect(lightboxKeyAction(' ', video)).toBe('togglePlayback');
		expect(lightboxKeyAction('Spacebar', video)).toBe('togglePlayback');
		expect(lightboxKeyAction('k', video)).toBe('togglePlayback');
		expect(lightboxKeyAction('K', video)).toBe('togglePlayback');
		// A photo has nothing to play, and Space must not be swallowed there.
		expect(lightboxKeyAction(' ', dialog)).toBe('none');
		expect(lightboxKeyAction('k', dialog)).toBe('none');
	});

	it('does not double-handle a key the browser control already owns', () => {
		// Space on the native control would play AND toggle if both ran.
		expect(lightboxKeyAction(' ', { ...video, targetIsMedia: true })).toBe('none');
		// Space on a focused button activates that button; do not also play.
		expect(lightboxKeyAction(' ', { ...video, targetIsButton: true })).toBe('none');
		expect(lightboxKeyAction('k', { ...video, targetIsButton: true })).toBe('none');
	});

	it('leaves every other key to the browser', () => {
		expect(lightboxKeyAction('a', dialog)).toBe('none');
		expect(lightboxKeyAction('Enter', dialog)).toBe('none');
		expect(lightboxKeyAction('Tab', dialog)).toBe('none');
	});
});
