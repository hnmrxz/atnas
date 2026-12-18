<script lang="ts">
	import { getContext, onMount } from 'svelte';
	import {
		CircleAlert,
		FolderOpen,
		Images,
		Pencil,
		Plus,
		RefreshCw,
		Star,
		Trash2,
		Upload,
		X
	} from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import PathPicker from '$lib/components/PathPicker.svelte';
	import PhotoLightbox from '$lib/components/PhotoLightbox.svelte';
	import PhotoWall from '$lib/components/PhotoWall.svelte';
	import PhotoDetailDrawer from './PhotoDetailDrawer.svelte';
	// The phone-backup entry point. It is a dialog, not a route: the destination it
	// defaults to is the folder the wall is showing, which only this component
	// knows (DESKTOP.md C4 — never re-read the tab URL for it).
	import PhotoBackupPanel from './PhotoBackupPanel.svelte';
	import {
		APP_HOST_CONTEXT,
		routeHost,
		type AppHostContext
	} from '$lib/components/desktop/context';
	import { pickAppHost } from '$lib/components/apps/host-mode';
	import {
		closeAlbum as closeAlbumState,
		closeDetail,
		createPhotosViewState,
		normalizeScope,
		openAlbum as openAlbumState,
		setFavoritesOnly as setFavoritesOnlyState,
		setSelecting as setSelectingState
	} from '$lib/photos-view-state';	import { getClient } from '$lib/client';
	import { confirmDangerous } from '$lib/confirm-dangerous.svelte';
	import { error as toastError, errorMessage, success as toastSuccess } from '$lib/toast.svelte';
	import type { FileEntry } from '$lib/files-view';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { translateRestError } from '$lib/i18n/restMessages';
	import {
		PHOTO_SCAN_BUDGET,
		clampLightboxIndex,
		dedupeImages,
		photoPath,
		scanBatchSize,
		scanCanDescend,
		scanEntersDirectory,
		type PhotoImage
	} from '$lib/photos';
	import { isMediaEntry } from '$lib/photo-media';
	import {
		CAPTURE_BATCH_ENDPOINT,
		CAPTURE_INFO_ENDPOINT,
		buildPhotoTimeline,
		captureFromEntry,
		readCaptureBatch,
		type PhotoCapture
	} from '$lib/photo-timeline';
	import {
		ALBUMS_LIST_METHOD,
		ALBUM_ADD_ITEMS_METHOD,
		ALBUM_CREATE_METHOD,
		ALBUM_DELETE_METHOD,
		ALBUM_REMOVE_ITEMS_METHOD,
		ALBUM_RENAME_METHOD,
		DEFAULT_LIMITS,
		FAVORITES_LIST_METHOD,
		FAVORITE_SET_METHOD,
		albumCoverCandidates,
		albumFull,
		albumImages,
		albumNameMessage,
		albumNameProblem,
		albumRoom,
		addablePaths,
		favoriteSet,
		filterFavorites,
		findAlbum,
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
	} from '$lib/photo-albums';
	import {
		THUMBNAIL_SIZE,
		thumbnailUrl
	} from '$lib/thumbnails';

	// PHOTOS / MEDIA — a photo wall over the existing file API, plus the curation
	// layer a family actually needs: albums and favourites.
	//
	// ONE implementation, mounted two ways (DESKTOP.md R2 C4). It runs as the
	// `/photos` route through the thin adapter in `routes/photos/+page.svelte`,
	// and inside a desktop window whose frame installs an `AppHostContext`. The
	// host decides only two things here — where `initial` comes from (Photos has
	// no query parameters, so there are none) and whether the surface is active.
	// The view itself reads no `window.location.search`: that global belongs to
	// the browser tab, not to a window.
	//
	// This page adds two engine routes for reading bytes. Tiles ask
	// `/api/files/thumbnail` (see `$lib/thumbnails.ts`) for a 256 px square the
	// engine decodes and caches, instead of downloading the original and letting
	// the browser scale it; and the wall asks `/api/files/photo-info/batch` once
	// per load for the EXIF capture dates it groups by (see
	// `$lib/photo-timeline.ts`). `/api/files/browse` still lists one directory per
	// request and `/api/files/content` still serves full-size bytes — the
	// lightbox uses it, because that is where the detail matters.
	//
	// ALBUMS AND FAVOURITES. Curation is stored by the engine, per account
	// (`engine/atnas-engine/src/photo_albums.rs`, RPC methods `photos.albums.*` /
	// `photos.favorites.*`), and this page is its only client. Three decisions
	// live here:
	//
	//   1. **Identity is the display path** (`photoPath()`), so an album is a
	//      list of paths for ONE user. A renamed or moved photo drops out of its
	//      album, which is why the album view prints how many of its items this
	//      scan did not find — a silent disappearance would be worse than the
	//      limitation itself. Nothing here rewrites an album behind the user's
	//      back.
	//   2. **The album view is the wall.** Opening an album intersects it with the
	//      current scan and hands the result to the same `buildPhotoTimeline()` +
	//      `PhotoWall` the timeline uses, so month headings, thumbnails, video
	//      posters and the lightbox are identical. An album never gets a second,
	//      subtly different renderer.
	//   3. **Selection is a mode, not a checkbox per tile.** Tiles are buttons;
	//      turning selection on makes each click toggle that photo for "Add to
	//      album", and every control remains a real button with an accessible
	//      name, so the whole flow is keyboard-operable.
	//
	// Why the scan is bounded (the honest part of "every image under a
	// filesystem"): walking /fs recursively from a browser is unbounded by
	// construction — one shared folder with a million files would hang the page
	// and the engine. `PHOTO_SCAN_BUDGET` caps listings (40), depth (3 levels
	// below the picked folder), images (200) and concurrency (4). The page shows
	// the counters, so the display is never presented as a complete inventory.
	//
	// Why the dates are one extra request and not one per tile: the wall needs up
	// to 200 dates, and each one is a header read on the engine. The batch route
	// takes the whole list (200 maximum), reads a bounded prefix per file and
	// answers in one response; a tile never triggers a lookup of its own.
	//
	// VIDEO: the scan admits playable video files too (`isMediaEntry`, see
	// `$lib/photo-media.ts`), because a phone library's videos are part of the same
	// folder. A video has no EXIF, so the engine answers the metadata call with
	// `source: 'mtime'` and the video lands under its file time's month — the exact
	// fallback rule an image without EXIF already follows. The tile and the player
	// are described in `PhotoWall.svelte` / `PhotoLightbox.svelte`; `PhotoImage` is
	// the wall's "one media tile" type, and a video is structurally identical.
	//
	// ONE view, two hosts (DESKTOP.md C4): a window frame installs
	// `APP_HOST_CONTEXT`; the route adapter passes a `host` prop. Both channels
	// are accepted because the registry hosts the route ADAPTER inside the frame,
	// and `pickAppHost` lets the window host win (window mode is
	// `windowId !== null`, never "which prop arrived"). Mounted with neither — a
	// test or a story — the view behaves like a clean `/photos`.

	/** The host this instance talks to. Never a second read of the tab's URL. */
	let { host: hostProp }: { host?: AppHostContext } = $props();
	const contextHost = getContext<AppHostContext | undefined>(APP_HOST_CONTEXT);
	const fallbackHost = routeHost({ initial: {} });
	const host: AppHostContext = $derived(
		pickAppHost({ prop: hostProp, context: contextHost, fallback: fallbackHost })
	);

	/**
	 * Window mode (`host.windowId !== null`) already wears the app's name on the
	 * frame's title bar. Repeating it as a 20px page title inside the frame is
	 * the "two title bars, two names" problem the v2 review named; the window
	 * keeps one title, and the view demotes its own to a section label.
	 */
	const inWindow = $derived(host.windowId !== null);

	/**
	 * A per-instance id prefix for the two `<label for>` / `id` pairs below.
	 * Fixed ids were fine for one mount and wrong for two: duplicate ids make
	 * every `for=` point at the first instance's field. `$props.id()` is unique
	 * per instance and identical between SSR and hydration.
	 */
	const instanceId = $props.id();

	/**
	 * Per-instance state (DESKTOP.md R2 C4). Everything that describes where the
	 * operator is — the scan root, the filter, the selection, the open album, the
	 * overlays — lives in one object built per mount by
	 * `createPhotosViewState()`; see `$lib/photos-view-state.ts` and its test.
	 * Two mounted views therefore have two objects and cannot share a selection.
	 */
	let view = $state(createPhotosViewState());

	/** The single-file EXIF read the detail drawer may need (batch miss/truncated). */
	let detailCapture = $state<PhotoCapture | null>(null);
	/** Which path `detailCapture` was read for, so stepping cannot show the wrong EXIF. */
	let detailCapturePath = $state<string | null>(null);
	let detailLoading = $state(false);
	let detailError = $state('');

	// ── engine DATA (not per-instance UI state) ──────────────────────────
	// What the scan found and what the curation store answered. Kept out of
	// `photos-view-state.ts` on purpose: that module is the operator's place in
	// the surface, this is the engine's answer, and the module must not become a
	// second description of an RPC payload.
	/** Media tiles collected by the scan: images, and videos the browser can play. */
	let images = $state<PhotoImage[]>([]);
	/** Listings issued in the current scan — shown to the operator, see above. */
	let dirsListed = $state(0);
	let loading = $state(true);
	/** Fatal: no listing succeeded, so there is no wall to show. Engine text. */
	let fatalError = $state('');
	/** Non-fatal: some folders were unreadable; the wall shows the rest. */
	let partialError = $state<{ count: number; message: string } | null>(null);
	/**
	 * EXIF metadata keyed by `photoPath()`, filled by one batch call per scan.
	 * Empty while the request is in flight or when it failed: the wall then groups
	 * by the browse listing's mtime, which is the pre-EXIF behaviour and still a
	 * truthful (if less useful) grouping.
	 */
	let captures = $state<ReadonlyMap<string, PhotoCapture>>(new Map());
	let captureLoading = $state(false);
	/** Paths the engine did not look at because the wall exceeded its batch cap. */
	let captureTruncated = $state(0);
	let captureLimit = $state(0);
	/** Non-fatal: the metadata request failed; the wall still shows file dates. */
	let captureError = $state('');
	/** Scan generation: a newer scan (or a new folder) invalidates the old one. */
	let scanToken = 0;
	/** The signed-in user's albums; empty until `photos.albums.list` answers. */
	let albums = $state<PhotoAlbum[]>([]);
	/** The engine's caps, as it published them (never a client-side guess). */
	let limits = $state<AlbumLimits>({ ...DEFAULT_LIMITS });
	/** Favourite paths, in the order they were starred. */
	let favorites = $state<string[]>([]);
	/** Non-fatal: the curation store could not be read; the wall still works. */
	let libraryError = $state('');
	let libraryLoading = $state(false);
	/** Album mutations in flight; actions are disabled while true. */
	let busy = $state(false);


	/**
	 * What the wall shows: the album being viewed, the favourites filter, or
	 * everything. The album takes precedence — opening one is an explicit view.
	 *
	 * Declared before `wall` because the timeline is built from it: the album
	 * view is the SAME wall (same month grouping, same tiles), restricted to the
	 * album's items, never a second renderer.
	 */
	const wallImages = $derived.by(() => {
		if (activeAlbum) return albumImages(activeAlbum, images).present;
		if (view.favoritesOnly) return filterFavorites(images, favoritesLookup);
		return images;
	});

	const wall = $derived(buildPhotoTimeline(wallImages, captures));
	const lightboxIndex = $derived(
		view.lightboxPath === null
			? -1
			: wall.images.findIndex((image) => photoPath(image) === view.lightboxPath)
	);
	const scopePath = $derived(view.root ? `/fs/${view.root}` : '/fs');

	const favoritesLookup = $derived(favoriteSet(favorites));
	const selectedLookup = $derived(new Set(view.selected));
	const orderedAlbums = $derived(sortAlbums(albums));
	const activeAlbum = $derived(findAlbum(albums, view.activeAlbumId));
	/** What this scan found of the open album, plus what it could not find. */
	const activeAlbumView = $derived(activeAlbum ? albumImages(activeAlbum, images) : null);
	/** Selection restricted to photos this scan still sees. */
	const selectedPaths = $derived(pruneSelection(view.selected, images));

	onMount(() => {
		void runScan();
		void loadCuration();
		// The backup entry point needs to upload files, and file upload is an
		// Operator-class mutation on the engine (`EndpointAccess::Mutation`). Asking
		// `auth.me` once keeps a ReadOnly account from opening a panel whose every
		// action would be refused. The panel itself is the authority on the rest:
		// scope errors and a missing role are reported where the user pressed.
		void (async () => {
			try {
				const identity = await getClient().call<{ role?: string }>('auth.me');
				backupAllowed = identity.role === 'admin' || identity.role === 'operator';
			} catch {
				backupAllowed = false;
			}
		})();
	});

	/** Does the backup entry point show at all? See the `auth.me` read above. */
	let backupAllowed = $state(false);
	let backupOpen = $state(false);

	function browseEntries(payload: unknown): FileEntry[] {
		if (typeof payload !== 'object' || payload === null) return [];
		const entries = (payload as { entries?: unknown }).entries;
		if (!Array.isArray(entries)) return [];
		return entries.filter(
			(entry): entry is FileEntry =>
				typeof entry === 'object' &&
				entry !== null &&
				typeof (entry as FileEntry).name === 'string' &&
				typeof (entry as FileEntry).is_dir === 'boolean'
		);
	}

	/**
	 * One directory listing, split into media files and subdirectories.
	 * Throws with the engine's own message on failure, because the page must be
	 * able to show it rather than a generic "something went wrong".
	 */
	async function listDir(
		path: string
	): Promise<{ images: PhotoImage[]; dirs: string[] }> {
		const res = await fetch(`/api/files/browse?path=${encodeURIComponent(path)}`);
		const payload: unknown = await res.json().catch(() => null);
		if (!res.ok) {
			throw new Error(translateRestError(payload) ?? i18n.t('photos.error.listFailed'));
		}
		const found: PhotoImage[] = [];
		const dirs: string[] = [];
		for (const entry of browseEntries(payload)) {
			if (entry.is_dir) dirs.push(entry.name);
			else if (isMediaEntry(entry)) found.push({ ...entry, dir: path });
		}
		return { images: found, dirs };
	}

	/** One directory's outcome inside a scan batch: listed, or the engine's error. */
	type DirScanJob = { path: string; depth: number };
	type DirScanResult =
		| { job: DirScanJob; found: { images: PhotoImage[]; dirs: string[] } }
		| { job: DirScanJob; error: string };

	/**
	 * Bounded, incremental breadth-first scan.
	 *
	 * The loop asks `scanBatchSize` how much it may still fetch; 0 means the
	 * budget is spent and the walk stops. Each batch is merged into `images`
	 * before the next one starts, so the wall fills in progressively instead of
	 * waiting for the whole tree.
	 */
	async function runScan(): Promise<void> {
		const token = ++scanToken;
		loading = true;
		fatalError = '';
		partialError = null;
		images = [];
		dirsListed = 0;
		captures = new Map();
		captureTruncated = 0;
		captureError = '';

		const queue: DirScanJob[] = [{ path: view.root, depth: 0 }];
		let failed = 0;
		let firstError = '';

		try {
			while (queue.length > 0) {
				const size = scanBatchSize(
					queue.length,
					{ dirsListed, imagesFound: images.length },
					PHOTO_SCAN_BUDGET
				);
				if (size === 0) break;

				const batch = queue.splice(0, size);
				dirsListed += batch.length;

				const listings: DirScanResult[] = await Promise.all(
					batch.map(async (job): Promise<DirScanResult> => {
						try {
							return { job, found: await listDir(job.path) };
						} catch (error) {
							return { job, error: error instanceof Error ? error.message : String(error) };
						}
					})
				);
				// A newer scan took over while this batch was in flight.
				if (token !== scanToken) return;

				const added: PhotoImage[] = [];
				for (const listing of listings) {
					if ('error' in listing) {
						failed += 1;
						if (!firstError) firstError = listing.error;
						continue;
					}
					added.push(...listing.found.images);
					if (!scanCanDescend(listing.job.depth)) continue;
					for (const name of listing.found.dirs) {
						if (!scanEntersDirectory(name)) continue;
						queue.push({
							path: listing.job.path ? `${listing.job.path}/${name}` : name,
							depth: listing.job.depth + 1
						});
					}
				}
				images = dedupeImages([...images, ...added]);
			}

			if (images.length === 0 && failed > 0) {
				// Nothing was readable: the engine's message IS the page state.
				fatalError = firstError;
			} else if (failed > 0) {
				partialError = { count: failed, message: firstError };
			}

			// One request for the whole wall, after the walk settled the image list.
			if (images.length > 0) await loadCaptureInfo(token);
		} catch (error) {
			if (token === scanToken) {
				fatalError = error instanceof Error ? error.message : String(error);
			}
		} finally {
			if (token === scanToken) loading = false;
		}
	}

	/**
	 * Fetch the capture metadata for every scanned image in ONE batch call.
	 *
	 * Failure here is never fatal: the wall keeps rendering with the file dates
	 * the listing already had, and the page says the capture dates were not read.
	 */
	async function loadCaptureInfo(token: number): Promise<void> {
		const paths = images.map(photoPath);
		if (paths.length === 0) return;
		captureLoading = true;
		captureError = '';
		captureTruncated = 0;
		captureLimit = 0;
		try {
			const res = await fetch(CAPTURE_BATCH_ENDPOINT, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ paths })
			});
			const payload: unknown = await res.json().catch(() => null);
			if (token !== scanToken) return;
			if (!res.ok) {
				// The engine's own message when it sent one; otherwise the status,
				// because "the capture dates were not read" must not look like a bug.
				const engineMessage = translateRestError(payload);
				captureError = i18n.t('photos.capture.error', {
					message: engineMessage ?? `HTTP ${res.status}`
				});
				return;
			}
			const batch = readCaptureBatch(payload);
			captures = batch.captures;
			captureTruncated = batch.truncated;
			captureLimit = batch.limit;
		} catch (error) {
			if (token !== scanToken) return;
			captureError = i18n.t('photos.capture.error', {
				message: error instanceof Error ? error.message : String(error)
			});
		} finally {
			if (token === scanToken) captureLoading = false;
		}
	}

	// ── albums and favourites ──

	/**
	 * Read the caller's albums and favourites. Failure is never fatal: the wall
	 * keeps working and the page says the curation store could not be read.
	 */
	async function loadCuration(): Promise<void> {
		libraryLoading = true;
		libraryError = '';
		try {
			const client = getClient();
			const [albumPayload, favoritePayload] = await Promise.all([
				client.call(ALBUMS_LIST_METHOD),
				client.call(FAVORITES_LIST_METHOD)
			]);
			const list = readAlbumList(albumPayload);
			albums = list.albums;
			limits = list.limits;
			favorites = readFavorites(favoritePayload).paths;
		} catch (error) {
			libraryError = i18n.t('photos.albums.error.load', { message: errorMessage(error) });
		} finally {
			libraryLoading = false;
		}
	}

	/** Replace the album list with the engine's answer to a mutation. */
	function applyAlbumList(payload: unknown): string | null {
		const list = readAlbumList(payload);
		albums = list.albums;
		limits = list.limits;
		return list.album_id;
	}

	function pickScope(path: string) {
		view.pickerOpen = false;
		view.root = normalizeScope(path);
		void runScan();
	}

	function scanAll() {
		view.root = '';
		void runScan();
	}

	function openLightbox(index: number) {
		const image = wall.images[index];
		if (image) view.lightboxPath = photoPath(image);
	}

	function setLightboxIndex(next: number) {
		const image = wall.images[clampLightboxIndex(next, wall.images.length)];
		view.lightboxPath = image ? photoPath(image) : null;
	}

	function toggleSelect(path: string) {
		view.selected = toggleSelection(view.selected, path);
	}

	function clearSelection() {
		view.selected = [];
	}

	function setFavoritesOnly(next: boolean) {
		setFavoritesOnlyState(view, next);
	}

	function openAlbum(album: PhotoAlbum) {
		openAlbumState(view, album.id);
	}

	function closeAlbum() {
		closeAlbumState(view);
	}

	/**
	 * Open the detail drawer for one item. The EXIF may already be in the wall's
	 * batch map (the normal path); it is re-read from the single `photo-info`
	 * route only when the batch did not cover this file — a truncated batch or a
	 * photo that arrived after it. That is the one case where a per-file read is
	 * worth a request, and the reason the drawer exists at all.
	 */
	function openDetails(image: PhotoImage): void {
		const path = photoPath(image);
		view.detailPath = path;
		detailError = '';
		detailLoading = false;
		if (captures.get(path)) {
			detailCapture = null;
			detailCapturePath = path;
			return;
		}
		detailCapture = null;
		detailCapturePath = path;
		void loadDetailInfo(path);
	}

	async function loadDetailInfo(path: string): Promise<void> {
		detailLoading = true;
		try {
			const res = await fetch(`${CAPTURE_INFO_ENDPOINT}?path=${encodeURIComponent(path)}`);
			const payload: unknown = await res.json().catch(() => null);
			// The drawer may have been closed or pointed at another photo.
			if (view.detailPath !== path) return;
			if (!res.ok) {
				detailError = i18n.t('photos.detail.error', {
					message: translateRestError(payload) ?? `HTTP ${res.status}`
				});
				return;
			}
			detailCapture = captureFromEntry(payload);
			if (!detailCapture) detailError = i18n.t('photos.detail.error', { message: 'photo-info' });
		} catch (error) {
			if (view.detailPath !== path) return;
			detailError = i18n.t('photos.detail.error', {
				message: error instanceof Error ? error.message : String(error)
			});
		} finally {
			if (view.detailPath === path) detailLoading = false;
		}
	}

	/** The item the detail drawer describes, resolved against the current wall. */
	const detailImage = $derived(
		view.detailPath === null
			? null
			: (wall.images.find((image) => photoPath(image) === view.detailPath) ?? null)
	);

	/** EXIF for the drawer: the wall's batch entry first, else the single read. */
	const detailMeta = $derived(
		view.detailPath === null
			? null
			: (captures.get(view.detailPath) ??
				(detailCapturePath === view.detailPath ? detailCapture : null))
	);

	/** Cover source for one album, or `null` when every candidate failed. */
	function coverSource(album: PhotoAlbum): string | null {
		const candidates = albumCoverCandidates(album, images);
		const index = view.coverIndex[album.id] ?? 0;
		if (index < 0 || index >= candidates.length) return null;
		return thumbnailUrl(candidates[index], THUMBNAIL_SIZE, 0);
	}

	/**
	 * One failed cover moves the album to its next candidate. The chain itself is
	 * `nextCoverIndex()` in the tested module, so an album whose first item is a
	 * HEIC (or was deleted since the scan) falls back instead of showing a broken
	 * picture.
	 */
	function advanceCover(album: PhotoAlbum) {
		const total = albumCoverCandidates(album, images).length;
		view.coverIndex = {
			...view.coverIndex,
			[album.id]: nextCoverIndex(view.coverIndex[album.id] ?? 0, total)
		};
	}

	function checkNewAlbumName(): boolean {
		const problem = albumNameProblem(view.newAlbumName, albums);
		view.newAlbumProblem = albumNameMessage(problem);
		return problem === null;
	}

	async function createAlbum(): Promise<void> {
		if (!checkNewAlbumName() || busy) return;
		busy = true;
		try {
			applyAlbumList(
				await getClient().call(ALBUM_CREATE_METHOD, { name: normalizeAlbumName(view.newAlbumName) })
			);
			view.newAlbumName = '';
			view.newAlbumProblem = '';
			toastSuccess(i18n.t('photos.albums.created'));
		} catch (error) {
			toastError(i18n.t('photos.albums.error.save', { message: errorMessage(error) }));
		} finally {
			busy = false;
		}
	}

	function startRename(album: PhotoAlbum) {
		view.renamingId = album.id;
		view.renameDraft = album.name;
		view.renameProblem = '';
	}

	function cancelRename() {
		view.renamingId = null;
		view.renameDraft = '';
		view.renameProblem = '';
	}

	async function saveRename(album: PhotoAlbum): Promise<void> {
		if (busy) return;
		const problem = albumNameProblem(view.renameDraft, albums, album.id);
		if (problem !== null) {
			view.renameProblem = albumNameMessage(problem);
			return;
		}
		busy = true;
		try {
			applyAlbumList(
				await getClient().call(ALBUM_RENAME_METHOD, {
					id: album.id,
					name: normalizeAlbumName(view.renameDraft)
				})
			);
			cancelRename();
			toastSuccess(i18n.t('photos.albums.renamed'));
		} catch (error) {
			toastError(i18n.t('photos.albums.error.save', { message: errorMessage(error) }));
		} finally {
			busy = false;
		}
	}

	/**
	 * Delete one album. The confirmation is the typed-name dialog, not a single
	 * click: curation is user data with no undo, and the dialog says in words that
	 * the photos themselves are untouched.
	 */
	async function deleteAlbum(album: PhotoAlbum): Promise<void> {
		if (busy) return;
		const confirmed = await confirmDangerous(
			i18n.t('photos.albums.deleteConfirmTitle'),
			i18n.t('photos.albums.deleteConfirmMessage'),
			album.name,
			{ confirmLabel: i18n.t('photos.albums.delete') }
		);
		if (!confirmed) return;
		busy = true;
		try {
			applyAlbumList(await getClient().call(ALBUM_DELETE_METHOD, { id: album.id }));
			if (view.activeAlbumId === album.id) view.activeAlbumId = null;
			toastSuccess(i18n.t('photos.albums.deleted'));
		} catch (error) {
			toastError(i18n.t('photos.albums.error.save', { message: errorMessage(error) }));
		} finally {
			busy = false;
		}
	}

	/**
	 * Add the current selection to one album.
	 *
	 * The paths sent are the intersection of the selection with what is already
	 * in the album (dropped) and with the room left in it (truncated), so the page
	 * can say exactly what happened instead of "added" after a silent no-op.
	 */
	async function addSelectionTo(album: PhotoAlbum): Promise<void> {
		if (busy) return;
		if (albumFull(album, limits)) {
			toastError(i18n.t('photos.albums.full', { limit: limits.max_album_items }));
			return;
		}
		const paths = addablePaths(album, selectedPaths, limits);
		if (paths.length === 0) {
			toastError(i18n.t('photos.albums.addedNone'));
			return;
		}
		busy = true;
		try {
			applyAlbumList(
				await getClient().call(ALBUM_ADD_ITEMS_METHOD, { id: album.id, paths })
			);
			view.selected = [];
			view.addTargetId = null;
			toastSuccess(
				i18n.t('photos.albums.added', { count: paths.length, name: album.name })
			);
		} catch (error) {
			toastError(i18n.t('photos.albums.error.save', { message: errorMessage(error) }));
		} finally {
			busy = false;
		}
	}

	/** Remove the selection from the album being viewed. */
	async function removeSelectionFromAlbum(): Promise<void> {
		const album = activeAlbum;
		if (busy || !album) return;
		const paths = album.items.filter((item) => selectedLookup.has(item));
		if (paths.length === 0) return;
		busy = true;
		try {
			applyAlbumList(
				await getClient().call(ALBUM_REMOVE_ITEMS_METHOD, { id: album.id, paths })
			);
			view.selected = [];
			toastSuccess(i18n.t('photos.albums.removed', { name: album.name }));
		} catch (error) {
			toastError(i18n.t('photos.albums.error.save', { message: errorMessage(error) }));
		} finally {
			busy = false;
		}
	}

	/**
	 * Star or unstar one photo. The update is optimistic (the star answers the
	 * click immediately) and reverted with the engine's answer on failure, so a
	 * refused write never leaves a star lit.
	 */
	async function toggleFavorite(path: string): Promise<void> {
		const next = !favoritesLookup.has(path);
		favorites = toggleFavoritePath(favorites, path, next, limits.max_favorites);
		try {
			favorites = readFavorites(
				await getClient().call(FAVORITE_SET_METHOD, { path, favorite: next })
			).paths;
		} catch (error) {
			favorites = toggleFavoritePath(favorites, path, !next, limits.max_favorites);
			toastError(i18n.t('photos.favorite.error', { message: errorMessage(error) }));
		}
	}
</script>

<div class="mx-auto max-w-7xl space-y-3">
	<!--
		The app toolbar (docs/ui-design-system.md §4): ONE row that answers "where am
		I" and "what is the main action". Left: the title and the scanned folder — the
		only place the scope is stated. Right: the primary action (choose the photo
		folder) first, then the secondary actions in a single group. Before this, the
		folder chip, the picker button, backup, scan-all and reload were five siblings
		of equal weight, so nothing read as the main action.
	-->
	<div data-app-toolbar class="flex flex-wrap items-center justify-between gap-3">
		<div class="flex min-w-0 items-center gap-2">
			{#if !inWindow}
				<h1 class="shrink-0 text-xl font-semibold">{i18n.t('photos.title')}</h1>
			{/if}
			<span
				data-app-scope
				class="inline-flex min-w-0 items-center gap-1.5 rounded-md border border-border bg-muted/30 px-2 py-1 font-mono text-xs text-muted-foreground"
				title={scopePath}>
				<FolderOpen class="size-3.5 shrink-0" />
				<span class="truncate">{scopePath}</span>
			</span>
		</div>
		<div class="flex flex-wrap items-center gap-2">
			<Button size="sm" onclick={() => (view.pickerOpen = true)}>
				<FolderOpen class="size-3.5" />
				{i18n.t('photos.chooseFolder')}
			</Button>
			{#if backupAllowed}
				<Button variant="outline" size="sm" aria-expanded={backupOpen} onclick={() => (backupOpen = true)}>
					<Upload class="size-3.5" />
					{i18n.t('photoBackup.title')}
				</Button>
			{/if}
			<div class="flex items-center gap-1 rounded-md border border-border/70 p-0.5">
				{#if view.root}
					<Button variant="ghost" size="sm" onclick={scanAll}>{i18n.t('photos.scanAll')}</Button>
				{/if}
				<Button variant="ghost" size="sm" onclick={() => void runScan()} disabled={loading}>
					<RefreshCw class="size-3.5" />
					{i18n.t('common.reload')}
				</Button>
			</div>
		</div>
	</div>

	<!-- One line of purpose under the toolbar rather than beside the title: at
	     375px it would otherwise wrap under everything. In a window it is dropped:
	     the frame's title bar is the "where am I" line there. -->
	{#if !inWindow}
		<p data-app-subtitle class="text-xs text-muted-foreground">{i18n.t('photos.subtitle')}</p>
	{/if}

	<!-- Curation controls. Two filters (everything / starred) and two modes
	     (select for an album / manage albums). Each is a real button with
	     `aria-pressed`, so the state is announced and the keyboard reaches it. -->
	<div
		data-app-filters
		class="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/20 px-2 py-1.5">
		<span class="text-xs text-muted-foreground">{i18n.t('photos.filter.label')}</span>
		<Button
			variant={view.favoritesOnly ? 'ghost' : 'secondary'}
			size="sm"
			aria-pressed={!view.favoritesOnly}
			onclick={() => setFavoritesOnly(false)}>
			{i18n.t('photos.filter.all')}
		</Button>
		<Button
			variant={view.favoritesOnly ? 'secondary' : 'ghost'}
			size="sm"
			aria-pressed={view.favoritesOnly}
			onclick={() => setFavoritesOnly(true)}>
			<Star class="size-3.5" fill={view.favoritesOnly ? 'currentColor' : 'none'} />
			{i18n.t('photos.filter.favorites')}
		</Button>
		<span class="grow"></span>
		<Button
			variant={view.selecting ? 'secondary' : 'ghost'}
			size="sm"
			aria-pressed={view.selecting}
			onclick={() => {
				setSelectingState(view, !view.selecting);
			}}>
			{i18n.t('photos.selection.toggle')}
		</Button>
		<Button variant="outline" size="sm" aria-expanded={view.albumsOpen} onclick={() => (view.albumsOpen = !view.albumsOpen)}>
			<Images class="size-3.5" />
			{view.albumsOpen ? i18n.t('photos.albums.hide') : i18n.t('photos.albums.show')}
		</Button>
	</div>

	{#if view.selecting}
		<p class="text-xs text-muted-foreground">{i18n.t('photos.selection.hint')}</p>
	{/if}

	{#if libraryLoading}
		<p class="text-xs text-muted-foreground" role="status">{i18n.t('photos.albums.loading')}</p>
	{:else if libraryError}
		<p class="text-xs text-muted-foreground" role="alert">{libraryError}</p>
	{/if}

	<!-- The album manager: create, rename, delete, and open. It is a list of
	     real controls, never a drag-and-drop surface, so it works from the
	     keyboard and from a screen reader. -->
	{#if view.albumsOpen}
		<div class="rounded-lg border border-border bg-muted/20 p-3">
			<h2 class="text-sm font-semibold">{i18n.t('photos.albums.title')}</h2>
			<form
				class="mt-2 flex flex-wrap items-end gap-2"
				onsubmit={(event) => {
					event.preventDefault();
					void createAlbum();
				}}>
				<div class="min-w-0 grow">
					<label class="text-xs text-muted-foreground" for={`${instanceId}-new-album`}>
						{i18n.t('photos.albums.createLabel')}
					</label>
					<Input
						id={`${instanceId}-new-album`}
						bind:value={view.newAlbumName}
						placeholder={i18n.t('photos.albums.namePlaceholder')}
						aria-describedby={view.newAlbumProblem ? `${instanceId}-new-album-error` : undefined}
						onblur={() => checkNewAlbumName()} />
				</div>
				<Button type="submit" size="sm" disabled={busy}>
					<Plus class="size-3.5" />
					{i18n.t('photos.albums.create')}
				</Button>
			</form>
			{#if view.newAlbumProblem}
				<p id={`${instanceId}-new-album-error`} class="mt-1 text-xs text-muted-foreground" role="alert">
					{view.newAlbumProblem}
				</p>
			{/if}
			{#if orderedAlbums.length === 0}
				<p class="mt-3 text-xs text-muted-foreground">{i18n.t('photos.albums.empty')}</p>
			{:else}
				<ul class="mt-3 space-y-1">
					{#each orderedAlbums as album (album.id)}
						{@const cover = coverSource(album)}
						{@const missingCount = albumImages(album, images).missing.length}
						<li class="flex flex-wrap items-center gap-2 rounded-md border border-border bg-background p-1.5">
							<Button
								variant="ghost"
								size="sm"
								class="h-auto min-w-0 flex-1 justify-start gap-2 px-1 text-left font-normal"
								aria-label={i18n.t('photos.albums.open', { name: album.name })}
								onclick={() => openAlbum(album)}>
								<span
									class="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted/40">
									{#if cover !== null}
										<img
											src={cover}
											alt={i18n.t('photos.albums.coverAlt', { name: album.name })}
											loading="lazy"
											decoding="async"
											class="h-full w-full object-cover"
											onerror={() => advanceCover(album)} />
									{:else}
										<Images class="size-4 text-muted-foreground" aria-hidden="true" />
									{/if}
								</span>
								<span class="min-w-0">
									<span class="block truncate text-sm font-medium">{album.name}</span>
									<span class="block text-xs tabular-nums text-muted-foreground">
										{i18n.t('photos.albums.itemCount', { count: album.items.length })}
										{#if missingCount > 0}
											· {i18n.t('photos.albums.missing', { count: missingCount })}
										{/if}
									</span>
								</span>
							</Button>
							{#if view.renamingId === album.id}
								<form
									class="flex min-w-0 flex-wrap items-center gap-1"
									onsubmit={(event) => {
										event.preventDefault();
										void saveRename(album);
									}}>
									<Input
										bind:value={view.renameDraft}
										aria-label={i18n.t('photos.albums.renameLabel', { name: album.name })}
										aria-describedby={view.renameProblem ? `${instanceId}-rename-error-${album.id}` : undefined} />
									<Button type="submit" size="sm" disabled={busy}>
										{i18n.t('photos.albums.renameSave')}
									</Button>
									<Button variant="ghost" size="sm" onclick={cancelRename}>
										{i18n.t('photos.albums.renameCancel')}
									</Button>
								</form>
								{#if view.renameProblem}
									<p
										id={`${instanceId}-rename-error-${album.id}`}
										class="w-full text-xs text-muted-foreground"
										role="alert">
										{view.renameProblem}
									</p>
								{/if}
							{:else}
								<Button
									variant="ghost"
									size="icon-sm"
									aria-label={i18n.t('photos.albums.rename', { name: album.name })}
									onclick={() => startRename(album)}>
									<Pencil class="size-4" />
								</Button>
							{/if}
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label={i18n.t('photos.albums.delete', { name: album.name })}
								onclick={() => void deleteAlbum(album)}>
								<Trash2 class="size-4" />
							</Button>
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	{/if}

	<!-- Selection bar: what is view.selected, and the two things a selection is for
	     (add it to an album, or remove it from the album being viewed). -->
	{#if view.selecting && selectedPaths.length > 0}
		<div class="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/20 p-2">
			<span class="text-xs tabular-nums">{i18n.t('photos.selection.count', { count: selectedPaths.length })}</span>
			{#if activeAlbum}
				<Button variant="outline" size="sm" disabled={busy} onclick={() => void removeSelectionFromAlbum()}>
					<X class="size-3.5" />
					{i18n.t('photos.albums.removeFrom', { name: activeAlbum.name })}
				</Button>
			{:else}
				<Button
					variant="outline"
					size="sm"
					aria-expanded={view.addTargetId !== null}
					disabled={busy || orderedAlbums.length === 0}
					onclick={() => (view.addTargetId = view.addTargetId === null ? 'menu' : null)}>
					<Plus class="size-3.5" />
					{i18n.t('photos.albums.addTo')}
				</Button>
			{/if}
			<Button variant="ghost" size="sm" onclick={clearSelection}>
				{i18n.t('photos.selection.clear')}
			</Button>
			{#if orderedAlbums.length === 0}
				<p class="text-xs text-muted-foreground">{i18n.t('photos.albums.empty')}</p>
			{:else if view.addTargetId !== null}
				<div class="w-full space-y-1" role="group" aria-label={i18n.t('photos.albums.addTo')}>
					{#each orderedAlbums as album (album.id)}
						<Button
							variant="ghost"
							size="sm"
							class="w-full justify-start text-left font-normal"
							aria-label={i18n.t('photos.albums.addToName', { name: album.name })}
							disabled={busy}
							onclick={() => void addSelectionTo(album)}>
							{album.name}
							<span class="text-xs tabular-nums text-muted-foreground">
								({album.items.length}/{limits.max_album_items})
							</span>
						</Button>
					{/each}
				</div>
			{/if}
		</div>
	{/if}

	<!-- What was actually scanned, with the caps spelled out: the wall is a
	     bounded sample of the tree, never "all your photos". -->
	{#if loading}
		<p class="text-xs text-muted-foreground" role="status">
			{i18n.t('photos.scanning', { dirs: dirsListed, images: images.length })}
		</p>
	{/if}

	{#if captureLoading}
		<p class="text-xs text-muted-foreground" role="status">{i18n.t('photos.capture.loading')}</p>
	{:else if captureTruncated > 0}
		<!-- The batch cap was hit: say how many photos were not looked up, and
		     which bound it was, instead of presenting a partial answer as whole. -->
		<p class="text-xs text-muted-foreground" role="status">
			{i18n.t('photos.capture.truncated', { count: captureTruncated, limit: captureLimit })}
		</p>
	{/if}

	{#if captureError}
		<p class="text-xs text-muted-foreground" role="alert">{captureError}</p>
	{/if}

	{#if partialError}
		<p class="text-xs text-muted-foreground" role="alert">
			{i18n.t('photos.error.partial', { count: partialError.count, message: partialError.message })}
		</p>
	{/if}

	{#if activeAlbum}
		<!-- The album view header: which album, how to leave it, and — the honest
		     part — how many of its items this scan could not find. A renamed file
		     drops out of its album, and that must be visible, not silent. -->
		<div class="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/20 p-2">
			<Button variant="ghost" size="sm" onclick={closeAlbum}>
				{i18n.t('photos.albums.back')}
			</Button>
			<h2 class="min-w-0 truncate text-sm font-semibold">
				{i18n.t('photos.albums.viewing', { name: activeAlbum.name })}
			</h2>
			{#if activeAlbumView && activeAlbumView.missing.length > 0}
				<p class="w-full text-xs text-muted-foreground" role="status">
					{i18n.t('photos.albums.viewMissing', {
						missing: activeAlbumView.missing.length,
						total: activeAlbumView.total
					})}
				</p>
			{:else if activeAlbumView && activeAlbumView.total === 0}
				<p class="w-full text-xs text-muted-foreground">
					{i18n.t('photos.albums.viewEmpty')}
				</p>
			{/if}
			<p class="w-full text-xs text-muted-foreground">
				{i18n.t('photos.albums.room', {
					room: albumRoom(activeAlbum, limits),
					limit: limits.max_album_items
				})}
			</p>
		</div>
	{/if}

	<div data-app-content class="space-y-3">
	{#if fatalError}
		<div class="rounded-lg border border-border bg-muted/30 p-4" role="alert">
			<div class="flex items-center gap-2">
				<CircleAlert class="size-4 shrink-0 text-muted-foreground" />
				<p class="text-sm font-medium">{i18n.t('photos.error.title')}</p>
			</div>
			<p class="mt-1 break-words text-sm text-muted-foreground">{fatalError}</p>
			<div class="mt-3 flex flex-wrap gap-2">
				<Button size="sm" onclick={() => (view.pickerOpen = true)}>
					{i18n.t('photos.chooseFolder')}
				</Button>
				<Button variant="secondary" size="sm" onclick={() => void runScan()}>
					{i18n.t('common.retry')}
				</Button>
				<Button variant="ghost" size="sm" href="/filesystems">
					{i18n.t('photos.error.openFilesystems')}
				</Button>
			</div>
		</div>
	{:else if loading && images.length === 0}
		<p class="py-16 text-center text-sm text-muted-foreground" role="status">
			{i18n.t('photos.loading')}
		</p>
	{:else if images.length === 0}
		<div
			data-app-empty
			class="flex flex-col items-center justify-center gap-2 py-12 text-center">
			<Images class="size-6 text-muted-foreground" aria-hidden="true" />
			<p class="text-sm font-medium">{i18n.t('photos.empty.title')}</p>
			<p class="max-w-[30rem] text-sm text-muted-foreground">
				{i18n.t('photos.empty.body', { path: scopePath })}
			</p>
			<Button class="mt-1" size="sm" onclick={() => (view.pickerOpen = true)}>
				{i18n.t('photos.chooseFolder')}
			</Button>
		</div>
	{:else if wall.images.length === 0}
		<!-- The scan found media, but the current filter/album selects none of it:
		     say which filter, rather than looking like an empty library. -->
		<p class="py-16 text-center text-sm text-muted-foreground" role="status">
			{i18n.t(view.favoritesOnly ? 'photos.favorites.none' : 'photos.albums.viewMissingAll')}
		</p>
	{:else}
		<PhotoWall
			{wall}
			onOpen={openLightbox}
			favorites={favoritesLookup}
			onToggleFavorite={(path) => void toggleFavorite(path)}
			selecting={view.selecting}
			selected={selectedLookup}
			onToggleSelect={toggleSelect} />
	{/if}

	</div>

	<!--
		The implementation notes, folded away.

		These four paragraphs (which clock decides a month, why HEIC thumbnails are
		not decoded, which containers the browser can play, what an album really
		is) used to sit under the wall as body text — a README rendered into the
		page (00-direction.md §1, row 5). They stay one click away because they
		answer real questions; they are no longer the page's content.
	-->
	<details class="disclosure mt-2" data-photos-notes>
		<summary>{i18n.t('photos.notes.summary')}</summary>
		<div class="mt-2 space-y-1.5">
			<p class="text-xs text-muted-foreground">
				{i18n.t('photos.summary', {
					dirs: dirsListed,
					maxDirs: PHOTO_SCAN_BUDGET.maxDirs,
					maxDepth: PHOTO_SCAN_BUDGET.maxDepth,
					images: images.length,
					maxImages: PHOTO_SCAN_BUDGET.maxImages
				})}
			</p>
			<p class="text-xs text-muted-foreground">{i18n.t('photos.captureNote')}</p>
			<p class="text-xs text-muted-foreground">{i18n.t('photos.thumbnailNote')}</p>
			<p class="text-xs text-muted-foreground">{i18n.t('photos.videoNote')}</p>
			<p class="text-xs text-muted-foreground">{i18n.t('photos.albums.pathNote')}</p>
		</div>
	</details>
</div>

<PathPicker
	open={view.pickerOpen}
	initialPath={view.root ? `/fs/${view.root}` : ''}
	title={i18n.t('photos.chooseFolder')}
	onPick={pickScope}
	onClose={() => (view.pickerOpen = false)} />

{#if lightboxIndex >= 0}
	<PhotoLightbox
		images={wall.images}
		index={lightboxIndex}
		{captures}
		favorites={favoritesLookup}
		onToggleFavorite={(path) => void toggleFavorite(path)}
		onDetails={openDetails}
		onClose={() => (view.lightboxPath = null)}
		onIndexChange={setLightboxIndex} />
{/if}

<!-- The phone-backup panel (atnas/PHOTO-BACKUP.md). Rendered last so its portal
     sits above the wall; it defaults its destination to the folder being shown. -->
<PhotoBackupPanel bind:open={backupOpen} defaultDir={view.root} onClose={() => (backupOpen = false)} />

<!-- The EXIF / image detail drawer (R2-06): a normal side panel over the
     viewer, so the file facts and the capture metadata have room without
     turning the full-bleed viewer into a table. Rendered after the lightbox so
     its portal sits above it; the dismiss stack still gets Escape first. -->
<PhotoDetailDrawer
	image={detailImage}
	capture={detailMeta}
	loading={detailLoading}
	error={detailError}
	favorite={detailImage ? favoritesLookup.has(photoPath(detailImage)) : undefined}
	onToggleFavorite={(path) => void toggleFavorite(path)}
	onClose={() => closeDetail(view)} />
