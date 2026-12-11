/**
 * Photos / media — albums and favourites, the curation layer over the wall.
 *
 * The wall itself is a bounded, read-only sample of a folder tree
 * (`$lib/photos.ts`): it can show a library but not organise one. DSM Photos
 * and fnOS both let you put photos in albums and star favourites, so this module
 * is every decision behind that layer that needs no browser:
 *
 *  1. **The engine contract.** `photos.albums.*` and `photos.favorites.*` are
 *     JSON-RPC methods served by `engine/nasty-engine/src/photo_albums.rs`. The
 *     engine keys the store on the authenticated username and never on a
 *     parameter, so these calls are implicitly "my albums"; there is no user
 *     argument anywhere in this module, by design.
 *
 *  2. **What identifies a photo: its display path.** `photoPath()` — the same
 *     string `/api/files/browse`, `/api/files/thumbnail` and `/api/files/content`
 *     take. The engine stores paths verbatim, so a photo that is **renamed or
 *     moved** no longer matches its album entry: it drops out of the album (the
 *     path stays behind, and a rename back would pick it up again). Nothing here
 *     pretends otherwise — see `albumImages()` and the "missing" count the album
 *     view prints. A content hash would survive a rename but would need an index
 *     of the whole library that the engine does not have, and would cost a read
 *     of every file.
 *
 *  3. **The bounds are the engine's.** A mirror of the engine's caps lives here
 *     so the UI can say "this album is full" with the real number before the
 *     request fails; `photo-albums.test.ts` asserts the two agree on the values a
 *     client can observe.
 *
 *  4. **The album view is the wall, restricted.** An album is not a second
 *     renderer: `albumImages()` intersects the album with the scan and the page
 *     hands the result to the same `buildPhotoTimeline()` + `PhotoWall` the
 *     timeline uses, so month grouping, thumbnails, video posters and the
 *     lightbox all behave identically. "Missing" is therefore honest in both
 *     directions: an album path the scan did not find is counted, never drawn as
 *     a broken tile.
 *
 *  5. **The cover fallback chain.** An album's cover is the first item the scan
 *     found; if that file cannot be decoded (HEIC, or a stale scan) the next
 *     candidate is tried, and after `ALBUM_COVER_CANDIDATES` failures the tile
 *     falls back to a neutral icon. That chain is `nextCoverIndex()`, a pure
 *     function, so the "no broken tile" rule is asserted rather than assumed.
 */

import { i18n } from './i18n/i18n.svelte';
import { photoPath, type PhotoImage } from './photos';

// ── The engine contract ─────────────────────────────────────────────────────

/** The signed-in user's albums plus the engine's limits. */
export const ALBUMS_LIST_METHOD = 'photos.albums.list';
/** Create one album; `{ name }`. */
export const ALBUM_CREATE_METHOD = 'photos.albums.create';
/** Rename one album; `{ id, name }`. */
export const ALBUM_RENAME_METHOD = 'photos.albums.rename';
/** Delete one album; `{ id }`. The photos are untouched. */
export const ALBUM_DELETE_METHOD = 'photos.albums.delete';
/** Append paths to one album; `{ id, paths }`. */
export const ALBUM_ADD_ITEMS_METHOD = 'photos.albums.add_items';
/** Drop paths from one album; `{ id, paths }`. */
export const ALBUM_REMOVE_ITEMS_METHOD = 'photos.albums.remove_items';
/** The signed-in user's favourite paths. */
export const FAVORITES_LIST_METHOD = 'photos.favorites.list';
/** Star or unstar one path; `{ path, favorite }`. */
export const FAVORITE_SET_METHOD = 'photos.favorites.set';

// ── Bounds, mirrored from `engine/nasty-engine/src/photo_albums.rs` ─────────

/** Albums one account may have (`MAX_ALBUMS`). */
export const MAX_ALBUMS = 100;
/** Paths one album may hold (`MAX_ALBUM_ITEMS`). */
export const MAX_ALBUM_ITEMS = 500;
/** Favourite paths one account may have (`MAX_FAVORITES`). */
export const MAX_FAVORITES = 1000;
/** Longest album name in characters (`MAX_ALBUM_NAME_CHARS`). */
export const MAX_ALBUM_NAME_CHARS = 64;
/**
 * Serialized bytes one account's albums+favourites may occupy
 * (`PHOTO_LIBRARY_MAX_BYTES`). The counts above are the readable bound; this is
 * the binding one, so the UI says "too many photos" rather than a byte count.
 */
export const PHOTO_LIBRARY_MAX_BYTES = 256 * 1024;

/**
 * Cover candidates tried before an album tile gives up and shows an icon.
 *
 * Three is a deliberate bound: the first item may be a HEIC the engine cannot
 * decode, and the next one may have been deleted since the scan, but a fourth
 * request would just be a thumbnail grid hiding in a 64 px tile.
 */
export const ALBUM_COVER_CANDIDATES = 3;

// ── Wire types ──────────────────────────────────────────────────────────────

/** One album, as `photos.albums.*` returns it. */
export interface PhotoAlbum {
	/** Stable identifier; a rename keeps it. */
	id: string;
	/** Display name, already trimmed by the engine. */
	name: string;
	/** Display paths in the order they were added; the first is the cover. */
	items: string[];
	/** Unix seconds. */
	created_at: number;
	/** Unix seconds. */
	updated_at: number;
}

/** The engine's limits, published so the UI never guesses a cap. */
export interface AlbumLimits {
	max_albums: number;
	max_album_items: number;
	max_favorites: number;
	max_bytes: number;
}

/** Result of `photos.albums.list` and of every album mutation. */
export interface AlbumList {
	albums: PhotoAlbum[];
	limits: AlbumLimits;
	/** The album this call changed, or `null` (a delete, or a plain list). */
	album_id: string | null;
}

/** Result of `photos.favorites.list` and `.set`. */
export interface Favorites {
	paths: string[];
	limit: number;
}

/** What this module uses when the engine's answer is unusable. */
export const DEFAULT_LIMITS: AlbumLimits = {
	max_albums: MAX_ALBUMS,
	max_album_items: MAX_ALBUM_ITEMS,
	max_favorites: MAX_FAVORITES,
	max_bytes: PHOTO_LIBRARY_MAX_BYTES
};

// ── Parsing the engine's answers ────────────────────────────────────────────

function objectOf(value: unknown): Record<string, unknown> | null {
	return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function textOf(value: unknown): string | null {
	return typeof value === 'string' ? value : null;
}

function countOf(value: unknown, fallback: number): number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0
		? Math.trunc(value)
		: fallback;
}

/**
 * Read one album, or `null` when the entry cannot be used.
 *
 * A malformed album is dropped rather than rendered half-empty: the list is
 * curation the user typed, so a broken document is a bug to surface as "no
 * albums", not a tile with an undefined name.
 */
export function albumFrom(payload: unknown): PhotoAlbum | null {
	const entry = objectOf(payload);
	if (!entry) return null;
	const id = textOf(entry.id);
	const name = textOf(entry.name);
	if (!id || !name) return null;
	const items = Array.isArray(entry.items)
		? entry.items.filter((item): item is string => typeof item === 'string')
		: [];
	return {
		id,
		name,
		items,
		created_at: countOf(entry.created_at, 0),
		updated_at: countOf(entry.updated_at, 0)
	};
}

/** Parse a `photos.albums.*` answer, falling back to "no albums" plus the caps. */
export function readAlbumList(payload: unknown): AlbumList {
	const body = objectOf(payload);
	const rows = Array.isArray(body?.albums) ? body.albums : [];
	const albums = rows
		.map((row) => albumFrom(row))
		.filter((album): album is PhotoAlbum => album !== null);
	const limits = objectOf(body?.limits);
	const albumId = textOf(body?.album_id);
	return {
		albums,
		limits: {
			max_albums: countOf(limits?.max_albums, MAX_ALBUMS),
			max_album_items: countOf(limits?.max_album_items, MAX_ALBUM_ITEMS),
			max_favorites: countOf(limits?.max_favorites, MAX_FAVORITES),
			max_bytes: countOf(limits?.max_bytes, PHOTO_LIBRARY_MAX_BYTES)
		},
		album_id: albumId && albumId.length > 0 ? albumId : null
	};
}

/** Parse a `photos.favorites.*` answer. Non-string rows are dropped. */
export function readFavorites(payload: unknown): Favorites {
	const body = objectOf(payload);
	const paths = Array.isArray(body?.paths)
		? body.paths.filter((path): path is string => typeof path === 'string')
		: [];
	return {
		paths,
		limit: countOf(body?.limit, MAX_FAVORITES)
	};
}

// ── Album names ─────────────────────────────────────────────────────────────

/** Trim and collapse internal whitespace — what the engine stores. */
export function normalizeAlbumName(name: string): string {
	return name.trim().replace(/\s+/g, ' ');
}

/** Why a proposed album name is unusable. */
export type AlbumNameProblem = 'empty' | 'tooLong' | 'duplicate';

/**
 * Is this name acceptable, and if not, why?
 *
 * Pure and total, so the create and rename forms share one rule and the tests
 * assert it without a browser. `exceptId` lets a rename keep its own name
 * without tripping the duplicate rule.
 */
export function albumNameProblem(
	name: string,
	albums: readonly PhotoAlbum[],
	exceptId?: string
): AlbumNameProblem | null {
	const normalized = normalizeAlbumName(name);
	if (normalized.length === 0) return 'empty';
	if (normalized.length > MAX_ALBUM_NAME_CHARS) return 'tooLong';
	const key = normalized.toLowerCase();
	const clash = albums.some(
		(album) => album.id !== exceptId && normalizeAlbumName(album.name).toLowerCase() === key
	);
	return clash ? 'duplicate' : null;
}

/** The translated sentence for a name problem ('' when there is none). */
export function albumNameMessage(problem: AlbumNameProblem | null): string {
	switch (problem) {
		case 'empty':
			return i18n.t('photos.albums.name.empty');
		case 'tooLong':
			return i18n.t('photos.albums.name.tooLong', { max: MAX_ALBUM_NAME_CHARS });
		case 'duplicate':
			return i18n.t('photos.albums.name.duplicate');
		default:
			return '';
	}
}

// ── Albums: order, lookup, covers ───────────────────────────────────────────

/**
 * Albums in display order: by name, case-insensitively and numerically ("Album
 * 2" before "Album 10"), then by id so two identically named albums (which the
 * engine rejects, but a hand-edited store could hold) never swap places between
 * renders.
 */
export function sortAlbums(albums: readonly PhotoAlbum[]): PhotoAlbum[] {
	return [...albums].sort(
		(a, b) =>
			a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) ||
			a.id.localeCompare(b.id)
	);
}

/** The album with this id, or `null`. */
export function findAlbum(albums: readonly PhotoAlbum[], id: string | null): PhotoAlbum | null {
	if (id === null) return null;
	return albums.find((album) => album.id === id) ?? null;
}

/** What the scan could and could not match for one album. */
export interface AlbumView {
	/** Album items the scan found, in album order. */
	present: PhotoImage[];
	/** Album paths the scan did not find, in album order. */
	missing: string[];
	/** `present.length + missing.length` — the album's item count. */
	total: number;
}

/**
 * Intersect an album with the wall's scan.
 *
 * A path is "present" when the current scan listed it. Everything else is
 * `missing`: renamed, moved, deleted, or simply outside the folder/limits this
 * scan covered. The album view prints that count instead of drawing a broken
 * tile, and the album itself is never rewritten — a rename back re-appears.
 */
export function albumImages(album: PhotoAlbum, images: readonly PhotoImage[]): AlbumView {
	const byPath = new Map<string, PhotoImage>();
	for (const image of images) byPath.set(photoPath(image), image);
	const present: PhotoImage[] = [];
	const missing: string[] = [];
	for (const item of album.items) {
		const image = byPath.get(item);
		if (image) present.push(image);
		else missing.push(item);
	}
	return { present, missing, total: album.items.length };
}

/** Just the count the album list shows next to each album. */
export function albumMissingCount(album: PhotoAlbum, images: readonly PhotoImage[]): number {
	const found = new Set(images.map(photoPath));
	return album.items.reduce((count, item) => (found.has(item) ? count : count + 1), 0);
}

/**
 * Cover candidates for one album: the present items, in album order, bounded by
 * [`ALBUM_COVER_CANDIDATES`].
 *
 * The caller renders `candidates[index]`'s thumbnail and advances with
 * [`nextCoverIndex`] on error, so a HEIC or a stale scan degrades to the next
 * item (and finally to a neutral icon) instead of a broken image.
 */
export function albumCoverCandidates(
	album: PhotoAlbum,
	images: readonly PhotoImage[]
): string[] {
	return albumImages(album, images).present.slice(0, ALBUM_COVER_CANDIDATES).map(photoPath);
}

/**
 * The next cover candidate to try, or `-1` when the chain is exhausted.
 *
 * A pure table so "an album cover never shows a broken tile" is testable: from
 * the last candidate the answer is `-1`, which the component draws as the album
 * icon.
 */
export function nextCoverIndex(current: number, total: number): number {
	if (total <= 0) return -1;
	const next = Math.trunc(current) + 1;
	return next >= 0 && next < total ? next : -1;
}

// ── Adding and removing items ───────────────────────────────────────────────

/** How many more photos fit in this album. */
export function albumRoom(album: PhotoAlbum, limits: AlbumLimits = DEFAULT_LIMITS): number {
	return Math.max(0, limits.max_album_items - album.items.length);
}

/** Is this album at its item cap? */
export function albumFull(album: PhotoAlbum, limits: AlbumLimits = DEFAULT_LIMITS): boolean {
	return albumRoom(album, limits) === 0;
}

/**
 * Which of `paths` an "add to album" should actually send: deduplicated, not
 * already in the album, and truncated to the room left in it.
 *
 * Truncating (rather than refusing the whole request) is what makes "add 20
 * selected photos to an album with 3 slots" do the three that fit and say so;
 * the caller can compare the lengths to tell the user. `limits` is the engine's
 * published caps, so a store written by a different engine version is bounded by
 * its own number rather than by this module's constant.
 */
export function addablePaths(
	album: PhotoAlbum,
	paths: readonly string[],
	limits: AlbumLimits = DEFAULT_LIMITS
): string[] {
	const held = new Set(album.items);
	const room = albumRoom(album, limits);
	const out: string[] = [];
	for (const path of paths) {
		if (held.has(path)) continue;
		if (out.length >= room) break;
		out.push(path);
		held.add(path);
	}
	return out;
}

// ── Favourites and selection ────────────────────────────────────────────────

/** The favourite paths as a lookup set. */
export function favoriteSet(paths: readonly string[]): ReadonlySet<string> {
	return new Set(paths);
}

/** Is this photo starred? */
export function isFavorite(favorites: ReadonlySet<string>, path: string): boolean {
	return favorites.has(path);
}

/**
 * The wall filtered to starred photos.
 *
 * Order is the wall's order (the caller already sorted by capture date), so a
 * "Favourites" filter reorders nothing — it only hides unstarred tiles.
 */
export function filterFavorites(
	images: readonly PhotoImage[],
	favorites: ReadonlySet<string>
): PhotoImage[] {
	return images.filter((image) => favorites.has(photoPath(image)));
}

/**
 * Star or unstar one path in a favourite list, without mutating the input.
 *
 * Used for the optimistic update before `photos.favorites.set` answers, and for
 * the revert when it fails. The cap is enforced here too (a client-side star
 * beyond the limit would only be refused by the engine, leaving the star
 * visually stuck on).
 */
export function toggleFavoritePath(
	paths: readonly string[],
	path: string,
	favorite: boolean,
	limit: number = MAX_FAVORITES
): string[] {
	const without = paths.filter((candidate) => candidate !== path);
	if (!favorite) return without;
	if (paths.includes(path)) return [...paths];
	if (paths.length >= limit) return [...paths];
	return [...paths, path];
}

/** Toggle one path in a selection, keeping selection order stable. */
export function toggleSelection(selected: readonly string[], path: string): string[] {
	return selected.includes(path)
		? selected.filter((candidate) => candidate !== path)
		: [...selected, path];
}

/**
 * Drop selected paths that are not in the current wall.
 *
 * Selection survives a rescan (it is a list of paths), but a rescan that no
 * longer contains a path must not silently add a photo that is gone: the caller
 * prunes with this before offering "Add to album".
 */
export function pruneSelection(
	selected: readonly string[],
	images: readonly PhotoImage[]
): string[] {
	const found = new Set(images.map(photoPath));
	return selected.filter((path) => found.has(path));
}
