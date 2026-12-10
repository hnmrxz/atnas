import { beforeEach, describe, expect, it } from 'vitest';
import { formatComponents } from './format';
import { i18n } from './i18n/i18n.svelte';
import {
	CAPTURE_BATCH_MAX,
	captureFromEntry,
	formatCamera,
	formatCaptureDate,
	formatDimensions,
	monthOf,
	orientationLabel,
	photoMetadataLines,
	readCaptureBatch,
	timelineRail,
	utcMonthKey,
	buildPhotoTimeline,
	type PhotoCapture
} from './photo-timeline';
import { buildPhotoWall, photoPath, type PhotoImage } from './photos';

// The wall's grouping rule is the whole point of the feature, so it is tested
// here without a browser:
//
//   - a photo the engine says has EXIF is grouped by the month the CAMERA
//     recorded, even when the file's mtime is a different month (a restored or
//     copied file) — that is the bug this replaced;
//   - a photo without EXIF is grouped under its own file time's month, not into
//     an "unknown" pile;
//   - only a photo with NO date at all makes the wall flat;
//   - the rail indexes each month by its offset in the flat order, so a tile can
//     still open the lightbox at the right position;
//   - the metadata labels say which clock the date came from, in both locales.

beforeEach(() => {
	i18n.set('en');
});

function image(dir: string, name: string, modified: number): PhotoImage {
	return { name, dir, is_dir: false, size: 2048, modified };
}

/** Epoch seconds for a local wall-clock instant (what an mtime is). */
function localEpoch(year: number, month: number, day: number, hour = 12): number {
	return Math.floor(new Date(year, month - 1, day, hour).getTime() / 1000);
}

/** Epoch seconds for a UTC instant (what an EXIF wall clock is reported as). */
function utcEpoch(year: number, month: number, day: number, hour = 12): number {
	return Math.floor(Date.UTC(year, month - 1, day, hour) / 1000);
}

function capture(
	path: string,
	capturedAt: number,
	over: Partial<PhotoCapture> = {}
): PhotoCapture {
	return {
		path,
		source: 'exif',
		capturedAt,
		cameraMake: null,
		cameraModel: null,
		orientation: 0,
		width: 0,
		height: 0,
		prefixTruncated: false,
		...over
	};
}

describe('photo-timeline: grouping by capture month', () => {
	it('groups by the EXIF month, not the month of a restored file', () => {
		// The file was restored today; the camera says July 2024.
		const restored = image('tank', 'holiday.jpg', localEpoch(2026, 12, 10));
		const taken = utcEpoch(2024, 7, 10);
		const wall = buildPhotoTimeline(
			[restored],
			new Map([[photoPath(restored), capture(photoPath(restored), taken)]])
		);

		expect(wall.mode).toBe('grouped');
		expect(wall.groups.map((group) => group.key)).toEqual([utcMonthKey(taken)]);
		expect(wall.groups[0].key).toBe('2024-07');
		expect(wall.groups[0].fromExif).toBe(1);
		expect(wall.groups[0].fromMtime).toBe(0);
		expect(wall.fromExif).toBe(1);
		expect(wall.undated).toBe(0);
	});

	it('puts a photo without EXIF in its own file month, not an unknown pile', () => {
		const exifPhoto = image('tank', 'taken.jpg', localEpoch(2026, 12, 10));
		const filePhoto = image('tank', 'scanned.jpg', localEpoch(2024, 3, 20));
		const wall = buildPhotoTimeline(
			[exifPhoto, filePhoto],
			new Map([[photoPath(exifPhoto), capture(photoPath(exifPhoto), utcEpoch(2024, 7, 10))]])
		);

		expect(wall.mode).toBe('grouped');
		// Two months, each holding its own photo: the file-time one is not
		// collected into a single "no date" bucket, because it has a date.
		expect(wall.groups.map((group) => group.key)).toEqual(['2024-07', '2024-03']);
		expect(wall.groups[1].images.map((photo) => photo.name)).toEqual(['scanned.jpg']);
		expect(wall.groups[1].fromExif).toBe(0);
		expect(wall.groups[1].fromMtime).toBe(1);
		expect(wall.fromMtime).toBe(1);
	});

	it('mixes EXIF and file-time photos inside the same month', () => {
		const camera = image('tank', 'camera.jpg', localEpoch(2026, 1, 1));
		const restored = image('tank', 'restored.jpg', localEpoch(2024, 9, 2));
		const wall = buildPhotoTimeline(
			[camera, restored],
			// A July capture date on a file whose mtime is a different month...
			new Map([[photoPath(camera), capture(photoPath(camera), utcEpoch(2024, 9, 1))]])
		);

		expect(wall.groups).toHaveLength(1);
		const [group] = wall.groups;
		expect(group.key).toBe('2024-09');
		expect(group.images.map((photo) => photo.name)).toEqual(['restored.jpg', 'camera.jpg']);
		// ... so the month heading can say how many of its photos are file dates.
		expect((group.fromExif ?? 0) + (group.fromMtime ?? 0)).toBe(group.images.length);
		expect(group.fromExif).toBe(1);
		expect(group.fromMtime).toBe(1);
	});

	it('orders months newest first and photos inside a month newest first', () => {
		const julyEarly = image('tank', 'early.jpg', 0);
		const julyLate = image('tank', 'late.jpg', 0);
		const march = image('tank', 'march.jpg', 0);
		const captures = new Map([
			[photoPath(julyEarly), capture(photoPath(julyEarly), utcEpoch(2024, 7, 2))],
			[photoPath(julyLate), capture(photoPath(julyLate), utcEpoch(2024, 7, 20))],
			[photoPath(march), capture(photoPath(march), utcEpoch(2024, 3, 3))]
		]);
		const wall = buildPhotoTimeline([julyEarly, march, julyLate], captures);

		expect(wall.groups.map((group) => group.key)).toEqual(['2024-07', '2024-03']);
		expect(wall.groups[0].images.map((photo) => photo.name)).toEqual(['late.jpg', 'early.jpg']);
		expect(wall.images.map((photo) => photo.name)).toEqual(['late.jpg', 'early.jpg', 'march.jpg']);
	});

	it('falls back to a flat wall only when a photo has no date at all', () => {
		const dated = image('tank', 'a.jpg', localEpoch(2024, 3, 20));
		const undated = image('tank', 'b.jpg', 0);
		const wall = buildPhotoTimeline([dated, undated], null);

		expect(wall.mode).toBe('flat');
		expect(wall.groups).toEqual([]);
		expect(wall.undated).toBe(1);
		// Dated photos keep their useful order; the undated one follows.
		expect(wall.images.map((photo) => photo.name)).toEqual(['a.jpg', 'b.jpg']);

		// An EXIF date rescues a file with no mtime: no flat wall for it.
		const rescued = buildPhotoTimeline(
			[undated],
			new Map([[photoPath(undated), capture(photoPath(undated), utcEpoch(2019, 5, 4))]])
		);
		expect(rescued.mode).toBe('grouped');
		expect(rescued.groups[0].key).toBe('2019-05');
	});

	it('has nothing to group when the scan found nothing', () => {
		const wall = buildPhotoTimeline([], new Map());
		expect(wall).toMatchObject({ mode: 'grouped', images: [], groups: [], undated: 0 });
	});

	it('reads an EXIF month in UTC and a file month in local time', () => {
		const photo = image('tank', 'a.jpg', localEpoch(2024, 3, 15));
		const taken = utcEpoch(2024, 7, 10);
		expect(monthOf(photo, null)).toBe('2024-03');
		expect(monthOf(photo, capture(photoPath(photo), taken))).toBe(utcMonthKey(taken));
		// An unusable EXIF timestamp is not a month: the file's own date is used.
		expect(monthOf(photo, capture(photoPath(photo), 0))).toBe('2024-03');
		expect(monthOf(image('tank', 'zero.jpg', 0), null)).toBeNull();
	});
});

describe('photo-timeline: the rail', () => {
	it('indexes each month by its offset in the flat order', () => {
		const captures = new Map<string, PhotoCapture>([
			['a.jpg', capture('a.jpg', utcEpoch(2024, 7, 20))],
			['b.jpg', capture('b.jpg', utcEpoch(2024, 7, 2))],
			['c.jpg', capture('c.jpg', utcEpoch(2024, 3, 3))],
			['d.jpg', capture('d.jpg', utcEpoch(2023, 12, 9))]
		]);
		const wall = buildPhotoTimeline(
			// dir '' makes `photoPath()` the bare file name, which is how the
			// captures map above is keyed.
			['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg'].map((name) => image('', name, 0)),
			captures
		);

		expect(wall.rail).toBeDefined();
		expect(wall.rail?.map((entry) => entry.key)).toEqual(['2024-07', '2024-03', '2023-12']);
		expect(wall.rail?.map((entry) => entry.count)).toEqual([2, 1, 1]);
		expect(wall.rail?.map((entry) => entry.start)).toEqual([0, 2, 3]);
		// The offset really addresses the first photo of that month.
		for (const entry of wall.rail ?? []) {
			const group = wall.groups.find((candidate) => candidate.key === entry.key);
			expect(group, `no group for ${entry.key}`).toBeDefined();
			expect(wall.images[entry.start]).toBe(group?.images[0]);
		}
		// The rail covers every photo exactly once.
		expect((wall.rail ?? []).reduce((sum, entry) => sum + entry.count, 0)).toBe(wall.images.length);
	});

	it('derives a rail for a plain wall that has none', () => {
		// `buildPhotoWall` (the mtime-only shape from $lib/photos) must still
		// render: its rail is derived from the groups rather than required.
		const plain = buildPhotoWall([
			image('tank', 'a.jpg', localEpoch(2024, 3, 2)),
			image('tank', 'b.jpg', localEpoch(2024, 3, 1)),
			image('tank', 'c.jpg', localEpoch(2024, 1, 1))
		]);
		expect('rail' in plain).toBe(false);
		expect(timelineRail(plain)).toEqual([
			{ key: '2024-03', start: 0, count: 2 },
			{ key: '2024-01', start: 2, count: 1 }
		]);
	});
});

describe('photo-timeline: the batch response', () => {
	const ok = {
		path: 'tank/a.jpg',
		source: 'exif',
		capturedAt: 1_720_615_200,
		cameraMake: 'Canon',
		cameraModel: 'EOS R6',
		orientation: 6,
		width: 4032,
		height: 3024,
		prefixTruncated: false
	};

	it('reads the engine bound and reports how many photos were not looked up', () => {
		const batch = readCaptureBatch({
			photos: [ok],
			requested: CAPTURE_BATCH_MAX + 5,
			limit: CAPTURE_BATCH_MAX,
			truncated: 5,
			prefixBytes: 262_144
		});
		expect(batch.captures.size).toBe(1);
		expect(batch.limit).toBe(CAPTURE_BATCH_MAX);
		expect(batch.truncated).toBe(5);
		expect(batch.requested).toBe(CAPTURE_BATCH_MAX + 5);
		expect(batch.captures.get('tank/a.jpg')?.orientation).toBe(6);
	});

	it('skips an entry the engine could not read, leaving the listing mtime in charge', () => {
		const batch = readCaptureBatch({
			photos: [{ path: 'tank/gone.jpg', source: 'mtime', capturedAt: 0, error: 'File not found' }]
		});
		expect(batch.captures.size).toBe(0);
	});

	it('ignores anything that is not a usable entry', () => {
		expect(captureFromEntry(null)).toBeNull();
		expect(captureFromEntry({})).toBeNull();
		expect(captureFromEntry({ path: '', source: 'exif' })).toBeNull();
		expect(readCaptureBatch(null).captures.size).toBe(0);
		expect(readCaptureBatch({ photos: 'nope' }).captures.size).toBe(0);
		// An unknown source is reported as the file time, never as EXIF.
		const unknown = captureFromEntry({ path: 'a.jpg', source: 'guess', capturedAt: 1234 });
		expect(unknown?.source).toBe('mtime');
		// An out-of-range orientation is "unknown", not a bogus rotation.
		expect(captureFromEntry({ path: 'a.jpg', orientation: 99 })?.orientation).toBe(0);
	});
});

describe('photo-timeline: metadata labels', () => {
	const photo = image('tank', 'sunset.jpg', localEpoch(2026, 12, 10));

	it('labels the date and where it came from, in English', () => {
		const lines = photoMetadataLines(photo, capture(photoPath(photo), utcEpoch(2024, 3, 5, 14)));
		const row = (key: string) => lines.find((line) => line.key === key);
		expect(row('date')?.label).toBe('Captured');
		expect(row('source')?.label).toBe('Date source');
		expect(row('source')?.value).toBe('EXIF (what the camera recorded)');
		expect(row('date')?.value).toContain('2024');
	});

	it('labels the same rows in Simplified Chinese', () => {
		i18n.set('zh-CN');
		const lines = photoMetadataLines(
			photo,
			capture(photoPath(photo), utcEpoch(2024, 3, 5, 14), {
				cameraMake: 'Canon',
				cameraModel: 'EOS R6',
				width: 4032,
				height: 3024
			})
		);
		const row = (key: string) => lines.find((line) => line.key === key);
		expect(row('date')?.label).toBe('拍摄时间');
		expect(row('source')?.label).toBe('时间来源');
		expect(row('source')?.value).toBe('EXIF（相机记录的时间）');
		expect(row('camera')?.value).toBe('Canon EOS R6');
		expect(row('dimensions')?.value).toBe('4032 × 3024');
		expect(row('date')?.value).toContain('2024年');
		i18n.set('en');
	});

	it('says the date came from the file when there is no EXIF', () => {
		const lines = photoMetadataLines(photo, null);
		const row = (key: string) => lines.find((line) => line.key === key);
		expect(row('source')?.value).toContain('modification time');
		expect(row('date')?.value).toContain('2026');
		// No camera tag, so no camera row: an absent fact is absent, not "None".
		expect(row('camera')).toBeUndefined();
		expect(row('dimensions')).toBeUndefined();
		expect(row('orientation')).toBeUndefined();
	});

	it('says the date is unknown when neither clock has it', () => {
		const undated = image('tank', 'blank.jpg', 0);
		const lines = photoMetadataLines(undated, null);
		expect(lines.find((line) => line.key === 'date')?.value).toBe('Not available');
		expect(lines.find((line) => line.key === 'source')?.value).toContain('modification time');
	});

	it('renders an EXIF date in UTC, exactly as the camera recorded it', () => {
		const taken = utcEpoch(2024, 3, 5, 14);
		const exif = capture(photoPath(photo), taken);
		// The same components and zone the component relies on: a viewer west of
		// the camera must not shift the wall clock it shows.
		expect(formatCaptureDate(exif, 0, 'en')).toBe(
			formatComponents(
				taken * 1000,
				{
					year: 'numeric',
					month: 'short',
					day: 'numeric',
					hour: '2-digit',
					minute: '2-digit',
					timeZone: 'utc'
				},
				'en'
			)
		);
		expect(formatCaptureDate(exif, 0, 'en')).toContain('2024');
		expect(formatCaptureDate(null, 0, 'en')).toBe('');
	});

	it('formats the camera without repeating the make', () => {
		expect(formatCamera('Canon', 'Canon EOS R6')).toBe('Canon EOS R6');
		expect(formatCamera('Nikon', 'D850')).toBe('Nikon D850');
		expect(formatCamera(null, 'EOS R6')).toBe('EOS R6');
		expect(formatCamera('  ', null)).toBe('');
		expect(formatCamera(null, null)).toBe('');
	});

	it('formats dimensions and only the rotations worth naming', () => {
		expect(formatDimensions(4032, 3024)).toBe('4032 × 3024');
		expect(formatDimensions(0, 3024)).toBe('');
		expect(formatDimensions(Number.NaN, 10)).toBe('');
		expect(orientationLabel(1)).toBe('');
		expect(orientationLabel(0)).toBe('');
		expect(orientationLabel(6)).toBe('90° clockwise');
		expect(orientationLabel(8)).toBe('90° counter-clockwise');
		expect(orientationLabel(3)).toBe('180°');
		expect(orientationLabel(2)).toBe('Mirrored');
	});
});
