/**
 * Photos / media — the video half of the wall, decided without a browser.
 *
 * The wall used to admit image extensions only (`isImageEntry`), so a phone
 * library's videos were invisible: DSM Photos and fnOS both show them, and a
 * wall that silently drops half a holiday is wrong about the folder it claims to
 * show. This module is the whole decision surface that adds them. Nothing here
 * needs a browser: `/api/files/content` already serves `video/mp4`, `video/webm`
 * and `video/quicktime` inline with `Accept-Ranges: bytes`, 206 and
 * `Content-Range`, so a native `<video>` element can seek, and
 * `/api/files/thumbnail` now answers a video path with a real poster frame
 * (`engine/nasty-engine/src/thumbnail.rs`).
 *
 * Five decisions live here:
 *
 *  1. **Which extensions count.** Only containers/codecs browsers actually decode
 *     (`PLAYABLE_VIDEO_EXTS`). A tile that opens a player saying "cannot play
 *     this" is worse than not offering it, so `mkv`, `avi` and `ogv` are excluded
 *     on purpose (Chromium/Safari cannot decode them reliably; Chromium dropped
 *     Ogg Theora in 123). Classification is by the file's last extension,
 *     lower-cased — the same rule `files-view.ts` uses, so the wall and the Files
 *     page never disagree — and it never inspects the bytes: the engine is the
 *     authority on what a file really is, and a header read per tile is exactly
 *     what the bounded scan exists to avoid. A misleading name is therefore
 *     classified by its name, which is stated in the comment on
 *     `isPlayableVideoName` rather than papered over.
 *
 *  2. **What a video tile draws.** A real poster frame, because the engine can
 *     now make one: `GET /api/files/thumbnail` answers a video path (mp4/m4v/
 *     webm/mov) with one frame extracted by ffmpeg, cover-cropped to the same
 *     square and cached like a photo thumbnail. So a video's tile requests the
 *     poster through the same thumbnail chain images use, and draws it with a
 *     play badge over it.
 *
 *     What that `<img>` must never get is the video itself. Two things enforce
 *     it: the plan sets `fallsBackToOriginal: false` for a video, so the
 *     thumbnail → original → icon chain goes straight from thumbnail to icon
 *     (`nextTileImageStage`), and the tile's `src` is built from `thumbnailUrl`
 *     only. An `<img>` pointed at the video is the fake-poster mistake: it
 *     downloads bytes and renders a broken image. The tests assert both.
 *
 *     A poster the engine cannot make — no ffmpeg in this build, or a corrupt /
 *     undecodable file — is the documented 415/422, and the tile falls back to
 *     the neutral surface it had before: a play badge plus the file name and
 *     size. A poster already in the engine's cache is still served.
 *
 *     A per-tile `<video preload="metadata">` stays excluded: it opens a Range
 *     request and pulls the container index of every file. At the wall's
 *     200-tile budget that is 200 extra requests and 200 partial downloads on a
 *     phone connection, to fill cells whose neighbours are 256 px thumbnails.
 *     The one video the user actually opens is worth reading, and that is what
 *     the lightbox does — on demand, with `preload="metadata"`.
 *
 *  3. **What can only be known after playback starts.** Duration and pixel size
 *     come from the browser's `loadedmetadata` event on the ONE video in the
 *     lightbox, never from a probe of the wall. `videoMetadataFrom()` normalises
 *     what that event reports (a MediaRecorder WebM legitimately reports
 *     `Infinity` until it is seeked), and `videoMetadataLines()` renders the rows.
 *
 *  4. **The keyboard map**, as a pure function. Video changes it: while a video is
 *     in the lightbox, Space/K must play and pause, and ArrowLeft/ArrowRight must
 *     seek rather than step to the next item *when the event landed on the video
 *     itself*. `lightboxKeyAction()` is that table, so the component stays a thin
 *     router and the policy is testable in the node environment.
 *
 *  5. **Honest duration formatting.** `1:03`, never `1:3` and never `0:00` for an
 *     unknown duration — an unknown value is an empty string, so a row simply
 *     does not appear rather than claiming a length.
 */

import { fileCategory, fileExt, type FileEntry } from './files-view';
import { i18n } from './i18n/i18n.svelte';
import { formatDimensions } from './photo-timeline';
import type { TileImageStage } from './thumbnails';

// ── Which video files the wall admits ───────────────────────────────────────

/**
 * Video containers a mainstream browser decodes, by extension.
 *
 *  - `mp4` / `m4v` — the MP4/ISO-BMFF container with H.264+AAC (or HEVC where the
 *    platform decodes it). Universal: Safari, Chrome, Edge, Firefox. The engine
 *    serves both as `video/mp4`.
 *  - `webm` — VP8/VP9/AV1 with Vorbis/Opus. Chrome, Edge, Firefox, and Safari
 *    14.1+ on macOS. Served as `video/webm`.
 *  - `mov` — QuickTime. Safari natively; Chrome and Firefox play MOV that carries
 *    H.264/AAC because the two containers share the same sample description.
 *    Served as `video/quicktime`.
 *
 * Deliberately absent: `mkv` (Chromium only muxes VP8/VP9/AV1 in Matroska and
 * refuses H.264 there; Safari does not open it), `avi` (no browser demuxes it)
 * and `ogv` (Chromium removed Ogg Theora in 123, Safari never had it). They stay
 * visible on the Files page, where a wrong guess costs nothing.
 */
export const PLAYABLE_VIDEO_EXTS: ReadonlySet<string> = new Set(['mp4', 'm4v', 'webm', 'mov']);

/**
 * Is this filename a video the wall may offer to play?
 *
 * Extension only, last dot, lower-cased: `CLIP.MOV` and `clip.mov` agree, and
 * `holiday.jpg.mp4` is a video (the last extension wins), while `clip.mp4.jpg`
 * is an image. A file whose bytes disagree with its name is misclassified here —
 * that is accepted, because the alternative is reading a header per tile, and the
 * player's error path (`photos.video.playbackFailed`) covers the case where the
 * name promised something the browser cannot decode.
 */
export function isPlayableVideoName(name: string): boolean {
	return PLAYABLE_VIDEO_EXTS.has(fileExt(name));
}

/** What one browse entry is, for the wall's purposes. */
export type PhotoMediaKind = 'image' | 'video' | 'other';

/**
 * Classify one filename.
 *
 * Images come from `fileCategory()` in `files-view.ts`, so the wall and the Files
 * page cannot disagree about what an image is; video is the narrower playable set
 * above rather than `fileCategory() === 'video'`, which also matches the
 * containers no browser plays.
 */
export function photoMediaKind(name: string): PhotoMediaKind {
	if (isPlayableVideoName(name)) return 'video';
	return fileCategory(name) === 'image' ? 'image' : 'other';
}

/**
 * May the scan collect this entry? Directories never qualify, even when one is
 * named `holiday.mp4` — the same rule `isImageEntry` applies to images.
 */
export function isMediaEntry(entry: FileEntry): boolean {
	return !entry.is_dir && photoMediaKind(entry.name) !== 'other';
}

// ── The tile decision ───────────────────────────────────────────────────────

/** What one tile draws. Decided here so the template has no policy in it. */
export interface PhotoTilePlan {
	kind: PhotoMediaKind;
	/**
	 * May the tile build an `<img>` `src` at all? Yes for an image and for a
	 * video poster: the engine's thumbnail route answers a video path with a real
	 * frame. The src is always the THUMBNAIL url — never the video path, which no
	 * browser decodes into an image.
	 */
	usesThumbnail: boolean;
	/** Draw the play affordance, which carries its own accessible name. */
	showsPlayAffordance: boolean;
	/** Print the file name and size under the picture (or instead of it). */
	showsFileLine: boolean;
	/**
	 * On a thumbnail error, may the tile retry the ORIGINAL bytes?
	 *
	 * Images: yes (the pre-thumbnail behaviour). Videos: never — "original" is
	 * the video itself, and pointing `<img>` at it is exactly the fake poster this
	 * module refuses. `nextTileImageStage` reads this field.
	 */
	fallsBackToOriginal: boolean;
	/**
	 * Would the tile mount a `<video>` of its own? Never, for any kind: per-tile
	 * metadata preload costs one request and one partial download per tile (see the
	 * module comment). Kept in the plan so the decision is asserted, not implied.
	 */
	usesInlineVideoElement: boolean;
}

/**
 * What a tile of this kind must render.
 *
 * Total over every kind on purpose: adding a class of file should force a
 * decision here rather than appear in the template by default. `other` never
 * reaches the wall (the scan admits images and playable videos only); it is
 * answered as "no thumbnail, no play badge, name only" so an unexpected entry
 * shows a labelled icon tile instead of firing an image request at a file that is
 * not an image.
 */
export function photoTilePlan(kind: PhotoMediaKind): PhotoTilePlan {
	switch (kind) {
		case 'video':
			return {
				kind,
				usesThumbnail: true,
				showsPlayAffordance: true,
				showsFileLine: true,
				fallsBackToOriginal: false,
				usesInlineVideoElement: false
			};
		case 'image':
			return {
				kind,
				usesThumbnail: true,
				showsPlayAffordance: false,
				showsFileLine: false,
				fallsBackToOriginal: true,
				usesInlineVideoElement: false
			};
		default:
			return {
				kind,
				usesThumbnail: false,
				showsPlayAffordance: false,
				showsFileLine: true,
				fallsBackToOriginal: false,
				usesInlineVideoElement: false
			};
	}
}

/**
 * The next `<img>` stage after an error — the one place the fake-poster rule is
 * enforced in the fallback chain.
 *
 * An image walks thumbnail → original → failed, as it did before thumbnails
 * existed. A video walks thumbnail → failed: its "original" is the video, and a
 * second `<img>` request aimed at it would download part of the file to render
 * a broken picture. The tile then shows its play badge with no picture at all.
 */
export function nextTileImageStage(
	plan: PhotoTilePlan,
	stage: TileImageStage
): TileImageStage {
	if (stage !== 'thumbnail') return 'failed';
	return plan.fallsBackToOriginal ? 'original' : 'failed';
}

// ── Duration and the metadata the player reports ────────────────────────────

/**
 * A player time: `1:03`, `12:05`, `1:02:05`; `''` when there is no usable value.
 *
 * Clock shape rather than `formatDuration()`'s words (`2m`), because this sits
 * next to a media position and a seek bar, where every player in the world uses
 * it. `0` and non-finite values return an empty string: a video whose length is
 * not known yet (or ever) must show no row, not `0:00`.
 */
export function formatVideoDuration(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds <= 0) return '';
	const total = Math.floor(seconds);
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const secs = total % 60;
	const paddedSeconds = String(secs).padStart(2, '0');
	if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${paddedSeconds}`;
	return `${minutes}:${paddedSeconds}`;
}

/** What `loadedmetadata` told us about the one opened video. */
export interface VideoMetadata {
	/** Seconds; 0 when the browser did not report a finite length. */
	duration: number;
	/** Display pixel width; 0 when unknown. */
	width: number;
	/** Display pixel height; 0 when unknown. */
	height: number;
}

/**
 * Normalise what a media element reports, or `null` when it reported nothing.
 *
 * Takes a plain object rather than an `HTMLVideoElement` so this is testable in
 * the node environment, and so the component cannot accidentally pass a stale or
 * unrelated element. Two real cases are handled deliberately: `duration` is
 * `Infinity` for a WebM that has not been seeked yet (treated as unknown, so no
 * row appears), and a stream may report 0x0 before the first frame.
 */
export function videoMetadataFrom(element: {
	duration: number;
	videoWidth: number;
	videoHeight: number;
}): VideoMetadata | null {
	if (!element) return null;
	const duration =
		Number.isFinite(element.duration) && element.duration > 0 ? element.duration : 0;
	const width =
		Number.isFinite(element.videoWidth) && element.videoWidth > 0
			? Math.trunc(element.videoWidth)
			: 0;
	const height =
		Number.isFinite(element.videoHeight) && element.videoHeight > 0
			? Math.trunc(element.videoHeight)
			: 0;
	if (duration === 0 && (width === 0 || height === 0)) return null;
	return { duration, width, height };
}

/** One video row in the lightbox's metadata block. */
export interface PhotoVideoMetadataLine {
	key: 'duration' | 'dimensions';
	label: string;
	value: string;
}

/**
 * The video-only metadata rows: duration and pixel size, each present only when
 * the browser really reported it. The image rows keep coming from
 * `photoMetadataLines()`, so a video still shows its date and — which clock that
 * date came from — like every other tile.
 */
export function videoMetadataLines(media: VideoMetadata): PhotoVideoMetadataLine[] {
	const lines: PhotoVideoMetadataLine[] = [];
	const duration = formatVideoDuration(media.duration);
	if (duration) {
		lines.push({ key: 'duration', label: i18n.t('photos.video.duration'), value: duration });
	}
	const dimensions = formatDimensions(media.width, media.height);
	if (dimensions) {
		lines.push({
			key: 'dimensions',
			label: i18n.t('photos.metadata.dimensions'),
			value: dimensions
		});
	}
	return lines;
}

// ── The lightbox keyboard map ───────────────────────────────────────────────

export type LightboxKeyAction =
	| 'close'
	| 'previous'
	| 'next'
	| 'first'
	| 'last'
	| 'togglePlayback'
	| 'none';

/** Where the key landed, as far as the lightbox needs to know. */
export interface LightboxKeyContext {
	/** The item on screen is a playable video. */
	isVideo: boolean;
	/** The event target is the `<video>` element (its native controls own the key). */
	targetIsMedia: boolean;
	/** The event target is a button (Space/Enter activate it; do not double-handle). */
	targetIsButton: boolean;
}

function isPlayPauseKey(key: string): boolean {
	// `'Spacebar'` is the pre-2015 Edge/IE spelling; `' '` is what every current
	// browser reports for the space bar.
	return key === ' ' || key === 'Spacebar' || key === 'k' || key === 'K';
}

/**
 * Resolve one keypress into one action.
 *
 * The precedence is the whole point:
 *   - Escape always closes the lightbox, even with focus on the video (if the
 *     video is in native fullscreen the browser consumes it first, which is the
 *     behaviour a viewer expects).
 *   - Space/K plays and pauses, but only while a video is on screen and only when
 *     the key did not land on the video or on a button — otherwise the browser's
 *     own control is already doing it and this would toggle twice.
 *   - With focus inside the video element, arrows and Home/End belong to its
 *     native seek/skip controls; nothing is hijacked.
 *   - Otherwise ArrowLeft/ArrowRight step the wall and Home/End jump to the ends,
 *     exactly as before video support.
 */
export function lightboxKeyAction(key: string, context: LightboxKeyContext): LightboxKeyAction {
	if (key === 'Escape') return 'close';
	if (
		context.isVideo &&
		!context.targetIsMedia &&
		!context.targetIsButton &&
		isPlayPauseKey(key)
	) {
		return 'togglePlayback';
	}
	if (context.targetIsMedia) return 'none';
	switch (key) {
		case 'ArrowLeft':
			return 'previous';
		case 'ArrowRight':
			return 'next';
		case 'Home':
			return 'first';
		case 'End':
			return 'last';
		default:
			return 'none';
	}
}
