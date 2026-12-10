import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import PhotosPage from '../routes/photos/+page.svelte';
import PhotoLightbox from './components/PhotoLightbox.svelte';
import PhotoWall from './components/PhotoWall.svelte';
import { i18n } from './i18n/i18n.svelte';
import { buildPhotoTimeline, type PhotoCapture } from './photo-timeline';
import { buildPhotoWall, photoPath, type PhotoImage } from './photos';

// Server-side rendering of the Photos page and its two components.
//
// What this CAN prove: the page mounts with its chrome and a loading state in
// both locales, the wall emits one month heading per month in the right order,
// every tile is a real button whose image asks the thumbnail endpoint with
// descriptive alt text, and the lightbox names its controls and shows the right
// photograph (the original) for a given index.
//
// What this CANNOT prove, and a browser is still needed for: that the grid is
// responsive, that the engine's thumbnail really decodes, that focus really
// lands in the dialog and returns on close, and that clicking the backdrop
// closes it.

beforeEach(() => {
	i18n.set('en');
});

function page(): string {
	return render(PhotosPage).body;
}

function image(dir: string, name: string, modified: number): PhotoImage {
	return { name, dir, is_dir: false, size: 2048, modified };
}

/** A March photo, a February photo and a December one, all with timestamps. */
function spacedImages(): PhotoImage[] {
	const march = Math.floor(new Date(2024, 2, 20, 12).getTime() / 1000);
	const marchEarly = Math.floor(new Date(2024, 2, 2, 12).getTime() / 1000);
	const february = Math.floor(new Date(2024, 1, 10, 12).getTime() / 1000);
	const december = Math.floor(new Date(2023, 11, 1, 12).getTime() / 1000);
	return [
		image('tank', 'sunset.jpg', march),
		image('tank', 'beach.jpg', marchEarly),
		image('tank/sub', 'winter.png', february),
		image('tank/sub', 'old.webp', december)
	];
}

/**
 * Split rendered `<button …>` tags. Quoted attribute values are matched as units
 * because the design-system classes contain `>` (`has-[>svg]:px-2.5`).
 */
function buttonTags(body: string): string[] {
	return body.match(/<button\b(?:[^>"']|"[^"]*"|'[^']*')*>/g) ?? [];
}

function buttonLabelled(body: string, ariaLabel: string): string | undefined {
	return buttonTags(body).find((tag) => tag.includes(`aria-label="${ariaLabel}"`));
}

/**
 * Does this tag carry the `disabled` ATTRIBUTE?
 *
 * A plain `toContain('disabled')` is a false positive here: the design-system
 * Button's class list legitimately contains `disabled:pointer-events-none` and
 * `disabled:opacity-50`, so that substring is present on every button.
 */
function isDisabled(tag: string | undefined): boolean {
	return tag !== undefined && /\sdisabled(?=[\s=>])/.test(tag);
}

describe('photos page: first paint, both locales', () => {
	it('renders its chrome and a loading state in English', () => {
		const body = page();
		expect(body).toContain('<h1');
		expect(body).toContain('Photos');
		expect(body).toContain('Every image under one folder, on a single wall.');
		expect(body).toContain('Choose folder');
		expect(body).toContain('Scanning for images…');
		// It starts on /fs (all storage) and offers the picker.
		expect(body).toContain('/fs');
		// What is still not thumbnailed is on the page, not only in a report.
		expect(body).toContain('Tiles are 256 px thumbnails the engine decodes');
	});

	it('renders Simplified Chinese once the locale is zh-CN', () => {
		i18n.set('zh-CN');
		const body = page();
		expect(body).toContain('照片');
		expect(body).toContain('把同一个文件夹下的所有图片集中到一面墙上。');
		expect(body).toContain('选择文件夹');
		expect(body).toContain('正在扫描图片…');
		expect(body).toContain('缩略图由引擎生成');
		expect(body).not.toContain('Choose folder');
		expect(body).not.toContain('Scanning for images');
	});

	it('points tiles at the real thumbnail endpoint, never an invented one', () => {
		expect(THUMBS).toContain("THUMBNAIL_ENDPOINT = '/api/files/thumbnail'");
		expect(THUMBS).toContain('?path=${encodeURIComponent(path)}&size=');
		// The wall asks for a thumbnail; only the lightbox uses the original.
		expect(WALL).toContain('thumbnailUrl(');
		// Neither component inlines the route: it comes from the tested module.
		expect(markup(WALL)).not.toMatch(/\/api\/files\/(?:thumb|thumbnail)/);
		expect(markup(PAGE)).not.toMatch(/\/api\/files\/(?:thumb|thumbnail)/);
	});
});

describe('photos wall: grouping and ordering', () => {
	it('renders one heading per month, newest month first', () => {
		const body = render(PhotoWall, {
			props: { wall: buildPhotoWall(spacedImages()), onOpen: () => {} }
		}).body;

		expect(body).toContain('March 2024');
		expect(body).toContain('February 2024');
		expect(body).toContain('December 2023');
		// Order on the page, not just in the data.
		expect(body.indexOf('March 2024')).toBeLessThan(body.indexOf('February 2024'));
		expect(body.indexOf('February 2024')).toBeLessThan(body.indexOf('December 2023'));
		// Newest image first inside a month.
		expect(body.indexOf('sunset.jpg')).toBeLessThan(body.indexOf('beach.jpg'));
	});

	it('labels each month in Chinese too', () => {
		i18n.set('zh-CN');
		const body = render(PhotoWall, {
			props: { wall: buildPhotoWall(spacedImages()), onOpen: () => {} }
		}).body;
		expect(body).toContain('3月');
		expect(body).toContain('2024');
		expect(body).not.toContain('March 2024');
	});

	it('renders a flat grid with no headings when a photo has no date at all', () => {
		const images = [image('tank', 'dated.jpg', 1700000000), image('tank', 'undated.jpg', 0)];
		const body = render(PhotoWall, {
			props: { wall: buildPhotoWall(images), onOpen: () => {} }
		}).body;
		expect(body).not.toContain('<h2');
		// It says WHY there are no month headings instead of silently going flat.
		expect(body).toContain('Some images have no readable capture date or modification time');
		expect(body).toContain('Photo dated.jpg');
		expect(body).toContain('Photo undated.jpg');
	});

	it('makes every tile a button that loads a thumbnail lazily', () => {
		const wall = buildPhotoWall([image('tank', 'hole in one.jpg', 1700000000)]);
		const body = render(PhotoWall, { props: { wall, onOpen: () => {} } }).body;

		expect(buttonTags(body).length).toBe(1);
		expect(body).toContain('src="/api/files/thumbnail?path=tank%2Fhole%20in%20one.jpg');
		expect(body).toContain('size=256');
		expect(body).toContain('&amp;v=1700000000');
		expect(body).toContain('alt="Photo hole in one.jpg"');
		expect(body).toContain('loading="lazy"');
		expect(body).toContain('decoding="async"');
		// The filename alone would be a poor description; the alt names it as a photo.
		expect(body).not.toContain('alt="hole in one.jpg"');
	});

	it('uses no animation, so there is nothing for prefers-reduced-motion to stop', () => {
		const body = render(PhotoWall, {
			props: { wall: buildPhotoWall(spacedImages()), onOpen: () => {} }
		}).body;
		expect(body).not.toMatch(/animate-/);
	});
});

describe('photos wall: capture-date grouping and the timeline', () => {
	// A restored file: the camera says July 2024, the filesystem says March 2024.
	const takenJuly = Math.floor(Date.UTC(2024, 6, 10, 12) / 1000);
	const marchMtime = Math.floor(new Date(2024, 2, 20, 12).getTime() / 1000);
	const julyMtime = Math.floor(new Date(2024, 6, 15, 12).getTime() / 1000);

	const restored = image('tank', 'holiday.jpg', marchMtime);
	const shot = image('tank', 'shot.jpg', julyMtime);
	const scanned = image('tank', 'scan.jpg', marchMtime);

	const captures = new Map<string, PhotoCapture>([
		[
			photoPath(restored),
			{
				path: photoPath(restored),
				source: 'exif',
				capturedAt: takenJuly,
				cameraMake: 'Canon',
				cameraModel: 'Canon EOS R6',
				orientation: 6,
				width: 4032,
				height: 3024,
				prefixTruncated: false
			}
		]
	]);

	function wallBody(): string {
		return render(PhotoWall, {
			props: { wall: buildPhotoTimeline([restored, shot, scanned], captures), onOpen: () => {} }
		}).body;
	}

	it('groups a restored photo by the month the camera recorded', () => {
		const body = wallBody();
		// July 2024 holds the camera-dated photo and the July file; March 2024
		// holds the scan, which has no EXIF of its own.
		expect(body).toContain('July 2024');
		expect(body).toContain('March 2024');
		expect(body.indexOf('July 2024')).toBeLessThan(body.indexOf('March 2024'));
		// The restored photo really is under the camera's month, not the file's:
		// it sits in the July section, which ends before March's begins.
		expect(body.indexOf('holiday.jpg')).toBeGreaterThan(
			body.indexOf('id="photos-month-2024-07"')
		);
		expect(body.indexOf('holiday.jpg')).toBeLessThan(body.indexOf('id="photos-month-2024-03"'));
	});

	it('renders sticky month headings and a rail to jump between them', () => {
		const body = wallBody();
		expect(body).toContain('sticky');
		expect(body).toContain('aria-label="Photo timeline"');
		expect(body).toContain('Jump to July 2024');
		expect(body).toContain('Jump to March 2024');
		// The rail counts what each month holds.
		expect(body).toMatch(/July 2024<\/span>\s*<span[^>]*>2<\/span>/);
	});

	it('says how many photos in a month use the file time instead of EXIF', () => {
		const body = wallBody();
		expect(body).toContain('1 of 2 photos here use the file time, not EXIF.');
	});

	it('shows no rail for a single month, where there is nothing to navigate', () => {
		const body = render(PhotoWall, {
			props: {
				wall: buildPhotoTimeline([shot], null),
				onOpen: () => {}
			}
		}).body;
		expect(body).toContain('July 2024');
		expect(body).not.toContain('Photo timeline');
	});

	it('shows the capture metadata in the lightbox and names its source', () => {
		const body = render(PhotoLightbox, {
			props: {
				images: [restored],
				index: 0,
				captures,
				onClose: () => {},
				onIndexChange: () => {}
			}
		}).body;
		expect(body).toContain('Captured');
		expect(body).toContain('Date source');
		expect(body).toContain('EXIF (what the camera recorded)');
		// The camera's redundant make prefix is collapsed, not printed twice.
		expect(body).toContain('Canon EOS R6');
		expect(body).not.toContain('Canon Canon');
		expect(body).toContain('4032 × 3024');
		expect(body).toContain('90° clockwise');
		expect(body).toContain('2024');
	});

	it('says the date came from the file when the photo has no EXIF', () => {
		const body = render(PhotoLightbox, {
			props: { images: [scanned], index: 0, onClose: () => {}, onIndexChange: () => {} }
		}).body;
		expect(body).toContain('Date source');
		expect(body).toContain('modification time');
		expect(body).not.toContain('EXIF (what the camera recorded)');
	});
});

describe('photos lightbox: controls and position', () => {
	const images = spacedImages();

	function lightbox(index: number): string {
		return render(PhotoLightbox, {
			props: { images, index, onClose: () => {}, onIndexChange: () => {} }
		}).body;
	}

	it('names its controls and shows the counter', () => {
		const body = lightbox(0);
		expect(body).toContain('1 / 4');
		expect(buttonLabelled(body, 'Previous photo'), 'no previous control').toBeTruthy();
		expect(buttonLabelled(body, 'Next photo'), 'no next control').toBeTruthy();
		expect(buttonLabelled(body, 'Close'), 'no close control').toBeTruthy();
		expect(body).toContain('role="dialog"');
		expect(body).toContain('aria-modal="true"');
		// Keyboard help is visible, and the arrow keys themselves are wired in the
		// component (see the source guard below).
		expect(body).toContain('Arrow keys move, Home and End jump, Escape closes.');
	});

	it('shows the photograph at the requested index', () => {
		const walls = buildPhotoWall(images);
		const body = lightbox(0);
		expect(body).toContain(
			`src="/api/files/content?path=${encodeURIComponent(photoPath(walls.images[0]))}"`
		);
		const last = lightbox(walls.images.length - 1);
		expect(last).toContain(`${walls.images.length} / ${walls.images.length}`);
		expect(last).toContain(
			`src="/api/files/content?path=${encodeURIComponent(photoPath(walls.images.at(-1)!))}"`
		);
	});

	it('clamps an out-of-range index instead of rendering nothing', () => {
		const body = lightbox(99);
		expect(body).toContain('4 / 4');
	});

	it('disables wrapping controls when there is only one image', () => {
		const body = render(PhotoLightbox, {
			props: {
				images: [image('tank', 'only.jpg', 1700000000)],
				index: 0,
				onClose: () => {},
				onIndexChange: () => {}
			}
		}).body;
		expect(isDisabled(buttonLabelled(body, 'Previous photo')), 'previous must be disabled').toBe(
			true
		);
		expect(isDisabled(buttonLabelled(body, 'Next photo')), 'next must be disabled').toBe(true);
		// The close control must stay usable.
		expect(isDisabled(buttonLabelled(body, 'Close')), 'close must stay enabled').toBe(false);
	});

	it('translates its controls and the alt text', () => {
		i18n.set('zh-CN');
		const body = lightbox(0);
		expect(buttonLabelled(body, '上一张照片'), 'no previous control').toBeTruthy();
		expect(buttonLabelled(body, '下一张照片'), 'no next control').toBeTruthy();
		expect(buttonLabelled(body, '关闭'), 'no close control').toBeTruthy();
		expect(body).toContain('照片 ');
	});
});

// ── Source guards ────────────────────────────────────────────────────────────
//
// NOT behaviour proof. These pin the structural decisions a reviewer cannot see
// from a passing render: the page walks with the tested budget, tiles go through
// the thumbnail route while only the lightbox uses the original-bytes route, the
// URL arithmetic lives in the tested `thumbnails.ts`, adds no native form
// controls to the design-system ratchet, and routes every key through the
// component that has the tested index arithmetic.

const PAGE = readFileSync(join(process.cwd(), 'src', 'routes', 'photos', '+page.svelte'), 'utf8');
const WALL = readFileSync(
	join(process.cwd(), 'src', 'lib', 'components', 'PhotoWall.svelte'),
	'utf8'
);
const LIGHTBOX = readFileSync(
	join(process.cwd(), 'src', 'lib', 'components', 'PhotoLightbox.svelte'),
	'utf8'
);
const LOGIC = readFileSync(join(process.cwd(), 'src', 'lib', 'photos.ts'), 'utf8');
const TIMELINE = readFileSync(join(process.cwd(), 'src', 'lib', 'photo-timeline.ts'), 'utf8');
const THUMBS = readFileSync(join(process.cwd(), 'src', 'lib', 'thumbnails.ts'), 'utf8');
const FILES_PAGE = readFileSync(
	join(process.cwd(), 'src', 'routes', 'files', '+page.svelte'),
	'utf8'
);

/** Markup only: comments and code in the <script> block cannot fake a control. */
function markup(source: string): string {
	return source.replace(/<script[\s\S]*?<\/script>/g, '');
}

describe('photos source guards (not behaviour proof)', () => {
	it('walks with the tested budget rather than an unbounded recursion', () => {
		expect(PAGE).toContain('PHOTO_SCAN_BUDGET');
		expect(PAGE).toContain('scanBatchSize(');
		expect(PAGE).toContain('scanCanDescend(');
		expect(PAGE).toContain('scanEntersDirectory(');
		// The queue is what bounds it: one directory per request, no `du`-style walk.
		expect(PAGE).toContain('dirsListed');
	});

	it('uses the browse route for the scan and the thumbnail route for tiles', () => {
		expect(PAGE).toContain('/api/files/browse?path=');
		// The wall's URL arithmetic is in the tested module, not in markup.
		expect(PAGE).toContain('PHOTO_SCAN_BUDGET');
		expect(WALL).toContain('thumbnailUrl(');
		expect(WALL).toContain('photoContentUrl(');
		expect(THUMBS).toContain("THUMBNAIL_ENDPOINT = '/api/files/thumbnail'");
		// Full-size bytes remain the lightbox's job.
		expect(LOGIC).toContain('/api/files/content?path=');
		expect(LIGHTBOX).toContain('photoContentUrl');
		// Same endpoint and the same encoding idiom as the Files page's own
		// `contentUrl()`. Matched loosely on purpose: the Files page is edited by
		// other work, and the contract here is "the same endpoint, percent-encoded",
		// not a byte-identical expression.
		expect(FILES_PAGE).toContain('/api/files/content?path=');
		expect(FILES_PAGE).toMatch(/\/api\/files\/content\?path=\$\{encodeURIComponent\(/);
	});

	it('picks the folder with the existing PathPicker', () => {
		expect(PAGE).toContain('<PathPicker');
		expect(PAGE).toContain('onPick={pickScope}');
	});

	it('asks for the capture dates once per wall, never per tile', () => {
		// One batch call after the walk settles the image list...
		expect(PAGE).toContain('CAPTURE_BATCH_ENDPOINT');
		expect(PAGE).toContain('readCaptureBatch(');
		expect(PAGE).toContain('buildPhotoTimeline(');
		// ...and the tile component has no endpoint of its own: it only renders
		// what the tested timeline module computed.
		expect(WALL).not.toMatch(/photo-info/);
		expect(WALL).toContain('timelineRail(');
		// The grouping rule is in the pure module, not in a template.
		expect(TIMELINE).toContain('export function buildPhotoTimeline');
		expect(TIMELINE).toContain('export function photoMetadataLines');
		expect(TIMELINE).toContain('CAPTURE_BATCH_MAX');
	});

	it('adds no native form controls to the design-system ratchet', () => {
		for (const [name, source] of Object.entries({ PAGE, WALL, LIGHTBOX })) {
			expect(markup(source), `${name} markup`).not.toMatch(
				/<(?:button|input|select|table|textarea)\b/
			);
		}
	});

	it('keeps every interactive element a labelled button', () => {
		expect(WALL).toContain('<Button');
		expect(LIGHTBOX).toContain('aria-label={i18n.t(\'photos.lightbox.previous\')}');
		expect(LIGHTBOX).toContain('aria-label={i18n.t(\'photos.lightbox.next\')}');
		expect(LIGHTBOX).toContain('aria-label={i18n.t(\'common.close\')}');
	});

	it('gives every image descriptive alt text', () => {
		expect(WALL).toContain("alt={i18n.t('photos.imageAlt'");
		expect(LIGHTBOX).toContain("alt={i18n.t('photos.imageAlt'");
	});

	it('routes every lightbox key through the tested index arithmetic', () => {
		expect(LIGHTBOX).toContain('<svelte:window onkeydown={handleKeydown}');
		expect(LIGHTBOX).toContain('Escape');
		expect(LIGHTBOX).toContain('ArrowLeft');
		expect(LIGHTBOX).toContain('ArrowRight');
		expect(LIGHTBOX).toContain('lightboxStep(');
		expect(LIGHTBOX).toContain('clampLightboxIndex(');
		// No animation anywhere: nothing to gate behind prefers-reduced-motion.
		expect(markup(LIGHTBOX)).not.toMatch(/animate-|transition/);
	});

	it('carries a page heading and the empty, loading and error states', () => {
		const body = markup(PAGE);
		expect(body).toContain('<h1');
		expect(PAGE).toContain("i18n.t('photos.loading')");
		expect(PAGE).toContain("i18n.t('photos.empty.title')");
		// The error state shows the engine's own message, not a generic string.
		expect(PAGE).toContain('translateRestError(');
		expect(PAGE).toContain('{fatalError}');
	});
});
