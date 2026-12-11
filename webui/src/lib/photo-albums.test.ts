/**
 * Albums and favourites, really tested.
 *
 * The wall was read-only; these tests cover the layer that lets a family curate
 * it, and they cover it where a check costs nothing:
 *
 *  - **The engine contract.** `photos.albums.*` / `photos.favorites.*` answers are
 *    parsed defensively (a malformed album is dropped, junk limits fall back to
 *    the documented caps), and the UI mirrors the engine's numbers. The real
 *    enforcement is the engine's (`engine/nasty-engine/src/photo_albums.rs`) and
 *    its own tests prove the caps, the per-user isolation, the atomic write and
 *    the concurrent-add behaviour.
 *  - **The identity limit, in data.** An album is a list of display paths, so a
 *    photo the scan no longer has is COUNTED as missing — never drawn as a
 *    broken tile and never silently dropped from the album.
 *  - **The cover fallback chain.** First present item, then the next, then the
 *    album icon: `nextCoverIndex` is the whole chain.
 *  - **The star and the selection**, as SSR: the state is carried by
 *    `aria-pressed` on a real button with an accessible name that says which way
 *    pressing it goes, in both locales.
 *
 * What needs a browser (and a real photo library) is recorded in the report, not
 * pretended here: that the engine's thumbnail really decodes these covers, that
 * focus survives the dialogs, and that a rename on the appliance leaves an album
 * item behind exactly as documented.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import PhotoWall from './components/PhotoWall.svelte';
import PhotoLightbox from './components/PhotoLightbox.svelte';
import { catalogs } from './i18n/catalogs';
import { i18n } from './i18n/i18n.svelte';
import { buildPhotoTimeline } from './photo-timeline';
import { photoPath, type PhotoImage } from './photos';
import {
	ALBUM_ADD_ITEMS_METHOD,
	ALBUMS_LIST_METHOD,
	ALBUM_COVER_CANDIDATES,
	ALBUM_CREATE_METHOD,
	ALBUM_DELETE_METHOD,
	ALBUM_REMOVE_ITEMS_METHOD,
	ALBUM_RENAME_METHOD,
	FAVORITES_LIST_METHOD,
	FAVORITE_SET_METHOD,
	MAX_ALBUMS,
	MAX_ALBUM_ITEMS,
	MAX_ALBUM_NAME_CHARS,
	MAX_FAVORITES,
	PHOTO_LIBRARY_MAX_BYTES,
	addablePaths,
	albumCoverCandidates,
	albumFull,
	albumImages,
	albumMissingCount,
	albumNameMessage,
	albumNameProblem,
	albumRoom,
	favoriteSet,
	filterFavorites,
	findAlbum,
	isFavorite,
	nextCoverIndex,
	normalizeAlbumName,
	pruneSelection,
	readAlbumList,
	readFavorites,
	sortAlbums,
	toggleFavoritePath,
	toggleSelection,
	type AlbumLimits,
	type PhotoAlbum
} from './photo-albums';

beforeEach(() => {
	i18n.set('en');
});

function image(dir: string, name: string, modified: number, size = 2048): PhotoImage {
	return { name, dir, is_dir: false, size, modified };
}

function album(id: string, name: string, items: string[]): PhotoAlbum {
	return { id, name, items, created_at: 1, updated_at: 2 };
}

function buttonTags(body: string): string[] {
	return body.match(/<button\b(?:[^>"']|"[^"]*"|'[^']*')*>/g) ?? [];
}

function buttonLabelled(body: string, ariaLabel: string): string | undefined {
	return buttonTags(body).find((tag) => tag.includes(`aria-label="${ariaLabel}"`));
}

describe('photo albums: the engine contract', () => {
	it('names the methods the engine registers', () => {
		// Pinned literals: the router dispatches on these exact strings
		// (`engine/nasty-engine/src/photo_albums.rs::try_route`).
		expect(ALBUMS_LIST_METHOD).toBe('photos.albums.list');
		expect(ALBUM_CREATE_METHOD).toBe('photos.albums.create');
		expect(ALBUM_RENAME_METHOD).toBe('photos.albums.rename');
		expect(ALBUM_DELETE_METHOD).toBe('photos.albums.delete');
		expect(ALBUM_ADD_ITEMS_METHOD).toBe('photos.albums.add_items');
		expect(ALBUM_REMOVE_ITEMS_METHOD).toBe('photos.albums.remove_items');
		expect(FAVORITES_LIST_METHOD).toBe('photos.favorites.list');
		expect(FAVORITE_SET_METHOD).toBe('photos.favorites.set');
	});

	it('mirrors the engine bounds a client can observe', () => {
		// `MAX_ALBUMS`, `MAX_ALBUM_ITEMS`, `MAX_FAVORITES`,
		// `PHOTO_LIBRARY_MAX_BYTES` in the engine module. These drive the
		// pre-flight hints only; the engine's own caps are what enforce them.
		expect(MAX_ALBUMS).toBe(100);
		expect(MAX_ALBUM_ITEMS).toBe(500);
		expect(MAX_FAVORITES).toBe(1000);
		expect(MAX_ALBUM_NAME_CHARS).toBe(64);
		expect(PHOTO_LIBRARY_MAX_BYTES).toBe(256 * 1024);
		expect(ALBUM_COVER_CANDIDATES).toBe(3);
	});

	it('parses an album list, keeping the order and the engine limits', () => {
		const list = readAlbumList({
			albums: [
				{ id: 'a', name: 'Holiday', items: ['tank/1.jpg'], created_at: 10, updated_at: 11 },
				{ id: 'b', name: 'Winter', items: [], created_at: 12, updated_at: 13 }
			],
			limits: { max_albums: 7, max_album_items: 8, max_favorites: 9, max_bytes: 10 },
			album_id: 'b'
		});
		expect(list.albums.map((entry) => entry.name)).toEqual(['Holiday', 'Winter']);
		expect(list.albums[0].items).toEqual(['tank/1.jpg']);
		expect(list.limits).toEqual({
			max_albums: 7,
			max_album_items: 8,
			max_favorites: 9,
			max_bytes: 10
		});
		expect(list.album_id).toBe('b');
	});

	it('drops a malformed album instead of rendering a nameless one', () => {
		const list = readAlbumList({
			albums: [
				null,
				'not an album',
				{ name: 'No id' },
				{ id: 'ok', name: 'Real', items: ['a.jpg', 7, 'b.jpg'] }
			]
		});
		expect(list.albums.length).toBe(1);
		// Non-string items are not paths; they would render as "[object Object]".
		expect(list.albums[0].items).toEqual(['a.jpg', 'b.jpg']);
		expect(list.album_id).toBeNull();
	});

	it('falls back to the documented caps when the answer is junk', () => {
		for (const payload of [null, {}, { albums: 'nope' }, 42]) {
			const list = readAlbumList(payload);
			expect(list.albums).toEqual([]);
			expect(list.limits.max_albums).toBe(MAX_ALBUMS);
			expect(list.limits.max_album_items).toBe(MAX_ALBUM_ITEMS);
			expect(list.limits.max_favorites).toBe(MAX_FAVORITES);
		}
	});

	it('parses favourite paths, dropping anything that is not a path', () => {
		expect(readFavorites({ paths: ['a.jpg', 3, null, 'b.jpg'], limit: 12 })).toEqual({
			paths: ['a.jpg', 'b.jpg'],
			limit: 12
		});
		expect(readFavorites(null)).toEqual({ paths: [], limit: MAX_FAVORITES });
	});
});

describe('photo albums: album logic', () => {
	it('orders albums by name, numerically and case-insensitively', () => {
		const albums = [
			album('1', 'album 10', []),
			album('2', 'Album 2', []),
			album('3', 'album 1', []),
			album('4', 'Zoo', [])
		];
		expect(sortAlbums(albums).map((entry) => entry.name)).toEqual([
			'album 1',
			'Album 2',
			'album 10',
			'Zoo'
		]);
		// The input is not reordered: the page keeps the engine's creation order.
		expect(albums[0].name).toBe('album 10');
	});

	it('finds an album by id, and answers null for no album', () => {
		const albums = [album('a', 'Holiday', [])];
		expect(findAlbum(albums, 'a')?.name).toBe('Holiday');
		expect(findAlbum(albums, 'missing')).toBeNull();
		expect(findAlbum(albums, null)).toBeNull();
	});

	it('intersects an album with the scan, in album order', () => {
		const images = [
			image('tank', 'b.jpg', 100),
			image('tank', 'a.jpg', 200),
			image('tank', 'c.jpg', 300)
		];
		const view = albumImages(album('a', 'Holiday', ['tank/b.jpg', 'tank/a.jpg']), images);
		// Album order, not wall order: the cover is the first item added.
		expect(view.present.map(photoPath)).toEqual(['tank/b.jpg', 'tank/a.jpg']);
		expect(view.missing).toEqual([]);
		expect(view.total).toBe(2);
	});

	it('counts a renamed or moved file as missing, never as a silent drop', () => {
		const images = [image('tank', 'renamed.jpg', 100)];
		const stored = album('a', 'Holiday', ['tank/original.jpg', 'tank/renamed.jpg']);
		const view = albumImages(stored, images);
		expect(view.present.map(photoPath)).toEqual(['tank/renamed.jpg']);
		expect(view.missing).toEqual(['tank/original.jpg']);
		expect(view.total).toBe(2);
		expect(albumMissingCount(stored, images)).toBe(1);
		// The album itself is untouched: a rename back re-appears.
		expect(stored.items).toEqual(['tank/original.jpg', 'tank/renamed.jpg']);
	});

	it('takes the cover from the first item the scan found, skipping absent ones', () => {
		const images = [image('tank', 'b.jpg', 100), image('tank', 'c.jpg', 200)];
		const stored = album('a', 'Holiday', ['tank/gone.jpg', 'tank/b.jpg', 'tank/c.jpg']);
		expect(albumCoverCandidates(stored, images)).toEqual(['tank/b.jpg', 'tank/c.jpg']);
	});

	it('bounds the cover candidates so a tile cannot become a grid', () => {
		const items = Array.from({ length: 10 }, (_, index) => `tank/${index}.jpg`);
		const images = items.map((item) => image(item.split('/')[0], item.split('/')[1], 1));
		expect(albumCoverCandidates(album('a', 'Holiday', items), images).length).toBe(
			ALBUM_COVER_CANDIDATES
		);
	});

	it('falls back through the cover chain and then gives up (the album icon)', () => {
		expect(nextCoverIndex(0, 3)).toBe(1);
		expect(nextCoverIndex(1, 3)).toBe(2);
		expect(nextCoverIndex(2, 3)).toBe(-1);
		expect(nextCoverIndex(0, 1)).toBe(-1);
		// No candidate at all is the same answer as an exhausted chain.
		expect(nextCoverIndex(0, 0)).toBe(-1);
		expect(nextCoverIndex(5, 3)).toBe(-1);
	});

	it('keeps album room and fullness inside the engine bounds', () => {
		const limits: AlbumLimits = {
			max_albums: 10,
			max_album_items: 2,
			max_favorites: 10,
			max_bytes: 1024
		};
		const full = album('a', 'Holiday', ['tank/1.jpg', 'tank/2.jpg']);
		expect(albumRoom(full, limits)).toBe(0);
		expect(albumFull(full, limits)).toBe(true);
		expect(albumFull(album('b', 'Winter', []), limits)).toBe(false);
		// The limits the engine published win over the module constant.
		expect(albumFull(full)).toBe(false);
	});

	it('adds only what fits and is not already in the album', () => {
		const limits: AlbumLimits = {
			max_albums: 10,
			max_album_items: 3,
			max_favorites: 10,
			max_bytes: 1024
		};
		const stored = album('a', 'Holiday', ['tank/1.jpg']);
		// Duplicates are dropped; the selection is truncated to the room left.
		expect(
			addablePaths(stored, ['tank/1.jpg', 'tank/2.jpg', 'tank/3.jpg', 'tank/4.jpg'], limits)
		).toEqual(['tank/2.jpg', 'tank/3.jpg']);
		expect(albumRoom(stored, limits)).toBe(2);
		// A full album accepts nothing, so the caller can say "full" instead of
		// sending a request the engine would refuse.
		expect(
			addablePaths(album('b', 'Full', ['a.jpg', 'b.jpg', 'c.jpg']), ['d.jpg'], limits)
		).toEqual([]);
	});

	it('normalises and validates album names on the client too', () => {
		expect(normalizeAlbumName('  Summer   2024  ')).toBe('Summer 2024');
		const albums = [album('a', 'Holiday', [])];
		expect(albumNameProblem('Holiday', albums)).toBe('duplicate');
		expect(albumNameProblem('  holiday ', albums)).toBe('duplicate');
		// A rename may keep its own name.
		expect(albumNameProblem('Holiday', albums, 'a')).toBeNull();
		expect(albumNameProblem('   ', albums)).toBe('empty');
		expect(albumNameProblem('x'.repeat(MAX_ALBUM_NAME_CHARS + 1), albums)).toBe('tooLong');
		expect(albumNameProblem('Winter', albums)).toBeNull();
	});

	it('translates a name problem for the form, and says nothing when it is fine', () => {
		expect(albumNameMessage(null)).toBe('');
		expect(albumNameMessage('empty')).toContain('name');
		expect(albumNameMessage('tooLong')).toContain(String(MAX_ALBUM_NAME_CHARS));
		expect(albumNameMessage('duplicate')).toContain('already exists');
		i18n.set('zh-CN');
		expect(albumNameMessage('empty')).not.toContain('name');
	});
});

describe('photo albums: favourites and selection', () => {
	const images = [
		image('tank', 'a.jpg', 300),
		image('tank', 'b.jpg', 200),
		image('tank', 'c.jpg', 100)
	];

	it('filters the wall to starred photos without reordering it', () => {
		const favorites = favoriteSet(['tank/c.jpg', 'tank/a.jpg']);
		expect(filterFavorites(images, favorites).map(photoPath)).toEqual([
			'tank/a.jpg',
			'tank/c.jpg'
		]);
		expect(isFavorite(favorites, 'tank/a.jpg')).toBe(true);
		expect(isFavorite(favorites, 'tank/b.jpg')).toBe(false);
	});

	it('stars and unstars without mutating the list, and stops at the limit', () => {
		const paths = ['tank/a.jpg'];
		expect(toggleFavoritePath(paths, 'tank/b.jpg', true)).toEqual([
			'tank/a.jpg',
			'tank/b.jpg'
		]);
		expect(paths).toEqual(['tank/a.jpg']);
		// Starring twice is one favourite; unstarring removes it.
		expect(toggleFavoritePath(paths, 'tank/a.jpg', true)).toEqual(['tank/a.jpg']);
		expect(toggleFavoritePath(paths, 'tank/a.jpg', false)).toEqual([]);
		// At the engine's cap a new star is refused locally, so the optimistic star
		// cannot get stuck on waiting for a rejection.
		expect(toggleFavoritePath(['a'], 'b', true, 1)).toEqual(['a']);
	});

	it('toggles a selection in place and prunes what the scan no longer has', () => {
		let selected: string[] = [];
		selected = toggleSelection(selected, 'tank/a.jpg');
		selected = toggleSelection(selected, 'tank/b.jpg');
		expect(selected).toEqual(['tank/a.jpg', 'tank/b.jpg']);
		selected = toggleSelection(selected, 'tank/a.jpg');
		expect(selected).toEqual(['tank/b.jpg']);
		// A rescan that lost a selected photo must not offer it for an album.
		expect(pruneSelection(['tank/a.jpg', 'tank/b.jpg'], images)).toEqual([
			'tank/a.jpg',
			'tank/b.jpg'
		]);
		expect(pruneSelection(['tank/gone.jpg'], images)).toEqual([]);
	});
});

// ── SSR ─────────────────────────────────────────────────────────────────────
//
// The wall in the album view is the SAME component as the timeline, restricted
// to the album's items. These render it with a favourite and a selection marked,
// so the two pieces of state a family actually sets are proven in the markup.

function wallBody(options: {
	favorites?: ReadonlySet<string>;
	selecting?: boolean;
	selected?: ReadonlySet<string>;
	names: string[];
}): string {
	const images = options.names.map((name, index) => image('tank', name, 1_700_000_000 + index));
	const wall = buildPhotoTimeline(images, null);
	// The star is drawn only when the caller passes the favourite state, exactly
	// like the page (and unlike a read-only wall render).
	const marks = options.favorites !== undefined;
	return render(PhotoWall, {
		props: {
			wall,
			onOpen: () => {},
			favorites: options.favorites,
			onToggleFavorite: marks ? () => {} : undefined,
			selecting: options.selecting,
			selected: options.selected,
			onToggleSelect: () => {}
		}
	}).body;
}

describe('photo albums: the wall with a favourite and an album selection (SSR)', () => {
	it('marks a favourite star in English, with the direction in its name', () => {
		const body = wallBody({
			names: ['sunset.jpg', 'beach.jpg'],
			favorites: favoriteSet(['tank/sunset.jpg'])
		});
		const starred = buttonLabelled(body, 'Remove sunset.jpg from favourites');
		const unstarred = buttonLabelled(body, 'Add beach.jpg to favourites');
		expect(starred, 'no starred button').toBeTruthy();
		expect(unstarred, 'no unstarred button').toBeTruthy();
		// The state is on the button, not only in a colour.
		expect(starred).toContain('aria-pressed="true"');
		expect(unstarred).toContain('aria-pressed="false"');
	});

	it('marks the album view selection, and keeps the tile a toggle', () => {
		const body = wallBody({
			names: ['album-a.jpg', 'album-b.jpg'],
			selecting: true,
			selected: new Set(['tank/album-a.jpg'])
		});
		expect(buttonLabelled(body, 'Deselect album-a.jpg')).toContain('aria-pressed="true"');
		expect(buttonLabelled(body, 'Select album-b.jpg')).toContain('aria-pressed="false"');
		// A wall rendered without the favourite state is not a toggle surface at
		// all: no star, and no `aria-pressed` on a tile that opens the viewer.
		const plain = wallBody({ names: ['album-a.jpg'] });
		expect(plain).not.toContain('aria-pressed');
	});

	it('renders only the album items, and never the photos it could not find', () => {
		const stored = album('a', 'Holiday', [
			'tank/first.jpg',
			'tank/missing.jpg',
			'tank/second.jpg'
		]);
		const scanned = [
			image('tank', 'first.jpg', 2),
			image('tank', 'second.jpg', 1),
			image('tank', 'unrelated.jpg', 3)
		];
		const view = albumImages(stored, scanned);
		const body = render(PhotoWall, {
			props: {
				wall: buildPhotoTimeline(view.present, null),
				onOpen: () => {},
				favorites: new Set<string>(),
				onToggleFavorite: () => {}
			}
		}).body;
		expect(body).toContain('first.jpg');
		expect(body).toContain('second.jpg');
		expect(body).not.toContain('unrelated.jpg');
		expect(body).not.toContain('missing.jpg');
		// ...and the count the page prints is the one computed from that scan.
		expect(view.missing).toEqual(['tank/missing.jpg']);
	});

	it('carries the same state in Simplified Chinese', () => {
		i18n.set('zh-CN');
		const body = wallBody({
			names: ['sunset.jpg', 'beach.jpg'],
			favorites: favoriteSet(['tank/sunset.jpg']),
			selecting: true,
			selected: new Set(['tank/beach.jpg'])
		});
		expect(buttonLabelled(body, '把 sunset.jpg 取消收藏')).toContain('aria-pressed="true"');
		expect(buttonLabelled(body, '把 beach.jpg 加入收藏')).toContain('aria-pressed="false"');
		// The selected tile announces the reverse action, in Chinese.
		expect(buttonLabelled(body, '取消选择 beach.jpg')).toContain('aria-pressed="true"');
		expect(buttonLabelled(body, '选择 sunset.jpg')).toContain('aria-pressed="false"');
		// No English star labels leaked into the Chinese render.
		expect(body).not.toContain('from favourites');
		expect(body).not.toContain('Deselect');
	});

	it('puts the same star in the lightbox, next to the other controls', () => {
		const images = [image('tank', 'sunset.jpg', 1_700_000_000)];
		const body = render(PhotoLightbox, {
			props: {
				images,
				index: 0,
				favorites: favoriteSet([]),
				onToggleFavorite: () => {},
				onClose: () => {},
				onIndexChange: () => {}
			}
		}).body;
		const star = buttonLabelled(body, 'Add sunset.jpg to favourites');
		expect(star, 'no star in the lightbox').toBeTruthy();
		expect(star).toContain('aria-pressed="false"');
		// Without the callback the viewer draws no star at all (read-only callers).
		const bare = render(PhotoLightbox, {
			props: { images, index: 0, onClose: () => {}, onIndexChange: () => {} }
		}).body;
		expect(bare).not.toContain('to favourites');
	});
});

// ── Source guards ───────────────────────────────────────────────────────────
//
// NOT behaviour proof. These pin the structural decisions a passing render
// cannot show: curation is the engine's (never `localStorage`), deleting an
// album is a typed-name confirmation, the missing count is surfaced, the cover
// goes through the tested fallback chain, and every translatable string comes
// from the catalog (a raw English sentence in the page would fail the i18n
// ratchet elsewhere, but a MISSING key silently renders as its own name here).

const PAGE = readFileSync(
	join(process.cwd(), 'src', 'lib', 'components', 'photos', 'PhotosView.svelte'),
	'utf8'
);
const WALL = readFileSync(
	join(process.cwd(), 'src', 'lib', 'components', 'PhotoWall.svelte'),
	'utf8'
);
const LIGHTBOX = readFileSync(
	join(process.cwd(), 'src', 'lib', 'components', 'PhotoLightbox.svelte'),
	'utf8'
);
const LOGIC = readFileSync(join(process.cwd(), 'src', 'lib', 'photo-albums.ts'), 'utf8');

/** Markup only: a comment or a script line cannot fake a control. */
function markup(source: string): string {
	return source.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '');
}

describe('photo albums source guards (not behaviour proof)', () => {
	it('keeps curation in the engine, never in this browser', () => {
		// localStorage would make an album per browser and per machine, which is
		// exactly the problem the engine store exists to solve.
		expect(PAGE).not.toContain('localStorage');
		expect(PAGE).toContain('ALBUMS_LIST_METHOD');
		expect(PAGE).toContain('FAVORITE_SET_METHOD');
		expect(LOGIC).toContain("'photos.albums.list'");
		expect(LOGIC).toContain("'photos.favorites.set'");
	});

	it('confirms an album delete with the typed-name dialog', () => {
		// Curation has no undo; a single click would lose an album and its order.
		expect(PAGE).toContain('confirmDangerous(');
		expect(PAGE).toContain('photos.albums.deleteConfirmMessage');
		expect(PAGE).toContain('album.name');
	});

	it('surfaces the missing count instead of hiding a renamed file', () => {
		expect(PAGE).toContain('photos.albums.viewMissing');
		expect(PAGE).toContain('activeAlbumView.missing.length');
		expect(PAGE).toContain('photos.albums.missing');
		// The rule is in the tested module, and the album's items are untouched.
		expect(LOGIC).toContain('export function albumImages');
		expect(LOGIC).toContain('missing.push(item)');
	});

	it('walks the cover fallback chain rather than showing a broken tile', () => {
		expect(PAGE).toContain('albumCoverCandidates(');
		expect(PAGE).toContain('nextCoverIndex(');
		expect(PAGE).toContain('advanceCover(');
		expect(LOGIC).toContain('export function nextCoverIndex');
		// No hand-rolled `<img src="/api/files/...">`: the URL comes from the
		// tested thumbnail module, like every other tile in the app.
		expect(markup(PAGE)).not.toMatch(/src="\/api\/files/);
	});

	it('adds no native form controls and keeps every action a labelled button', () => {
		for (const [name, source] of Object.entries({ PAGE, WALL, LIGHTBOX })) {
			expect(markup(source), `${name} markup`).not.toMatch(
				/<(?:button|input|select|table|textarea)\b/
			);
		}
		// The create and rename forms use the Input primitive, not a raw <input>.
		expect(PAGE).toContain('<Input');
		expect(PAGE).toContain("i18n.t('photos.albums.create')");
		expect(PAGE).toContain("i18n.t('photos.albums.renameSave')");
	});

	it('names every curation string in both catalogs', () => {
		const keys = new Set<string>();
		for (const source of [PAGE, WALL, LIGHTBOX]) {
			for (const match of source.matchAll(/'((?:photos\.(?:albums|favorite|selection|filter)\.[A-Za-z0-9._]+))'/g)) {
				keys.add(match[1]);
			}
		}
		expect(keys.size).toBeGreaterThan(20);
		for (const key of keys) {
			expect(catalogs.en[key], `English catalog is missing ${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `zh-CN catalog is missing ${key}`).toBeTruthy();
			// A key with no sentence is a key that renders as its own name.
			expect(catalogs.en[key]).not.toBe(key);
		}
	});
});
