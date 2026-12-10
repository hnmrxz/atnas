<script lang="ts">
	import { onMount } from 'svelte';
	import { CircleAlert, FolderOpen, Images, RefreshCw } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import PathPicker from '$lib/components/PathPicker.svelte';
	import PhotoLightbox from '$lib/components/PhotoLightbox.svelte';
	import PhotoWall from '$lib/components/PhotoWall.svelte';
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
		buildPhotoTimeline,
		readCaptureBatch,
		type PhotoCapture
	} from '$lib/photo-timeline';

	// PHOTOS / MEDIA — a photo wall over the existing file API.
	//
	// This page adds two engine routes. Tiles ask `/api/files/thumbnail` (see
	// `$lib/thumbnails.ts`) for a 256 px square the engine decodes and caches,
	// instead of downloading the original and letting the browser scale it; and
	// the wall asks `/api/files/photo-info/batch` once per load for the EXIF
	// capture dates it groups by (see `$lib/photo-timeline.ts`). `/api/files/browse`
	// still lists one directory per request and `/api/files/content` still serves
	// full-size bytes — the lightbox uses it, because that is where the detail
	// matters.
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

	/** Chosen scan root, relative to /fs ('' = every mounted filesystem). */
	let root = $state('');
	/** Media tiles collected by the scan: images, and videos the browser can play. */
	let images = $state<PhotoImage[]>([]);
	/** Listings issued in the current scan — shown to the operator, see above. */
	let dirsListed = $state(0);
	let loading = $state(true);
	/** Fatal: no listing succeeded, so there is no wall to show. Engine text. */
	let fatalError = $state('');
	/** Non-fatal: some folders were unreadable; the wall shows the rest. */
	let partialError = $state<{ count: number; message: string } | null>(null);
	let pickerOpen = $state(false);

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

	// The lightbox is addressed by image path, not by index: the wall re-sorts as
	// batches arrive (and again when the capture dates land), and an index
	// captured before a batch would point at a different photo. The index is
	// derived, so ordering changes cannot desync it.
	let lightboxPath = $state<string | null>(null);

	const wall = $derived(buildPhotoTimeline(images, captures));
	const lightboxIndex = $derived(
		lightboxPath === null
			? -1
			: wall.images.findIndex((image) => photoPath(image) === lightboxPath)
	);
	const scopePath = $derived(root ? `/fs/${root}` : '/fs');

	onMount(() => {
		void runScan();
	});

	function normalizeScope(path: string): string {
		return path.replace(/^\/fs\/?/, '').replace(/^\/+/, '').replace(/\/+$/, '');
	}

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

		const queue: DirScanJob[] = [{ path: root, depth: 0 }];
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

	function pickScope(path: string) {
		pickerOpen = false;
		root = normalizeScope(path);
		void runScan();
	}

	function scanAll() {
		root = '';
		void runScan();
	}

	function openLightbox(index: number) {
		const image = wall.images[index];
		if (image) lightboxPath = photoPath(image);
	}

	function setLightboxIndex(next: number) {
		const image = wall.images[clampLightboxIndex(next, wall.images.length)];
		lightboxPath = image ? photoPath(image) : null;
	}
</script>

<div class="mx-auto max-w-7xl space-y-3">
	<div class="flex flex-wrap items-end justify-between gap-3">
		<div class="min-w-0">
			<h1 class="text-xl font-semibold">{i18n.t('photos.title')}</h1>
			<p class="text-sm text-muted-foreground">{i18n.t('photos.subtitle')}</p>
		</div>
		<div class="flex flex-wrap items-center gap-2">
			<span
				class="inline-flex min-w-0 items-center gap-1.5 rounded-md border border-border bg-muted/30 px-2 py-1 font-mono text-xs text-muted-foreground">
				<FolderOpen class="size-3.5 shrink-0" />
				<span class="truncate">{scopePath}</span>
			</span>
			<Button variant="outline" size="sm" onclick={() => (pickerOpen = true)}>
				<FolderOpen class="size-3.5" />
				{i18n.t('photos.chooseFolder')}
			</Button>
			{#if root}
				<Button variant="ghost" size="sm" onclick={scanAll}>{i18n.t('photos.scanAll')}</Button>
			{/if}
			<Button variant="ghost" size="sm" onclick={() => void runScan()} disabled={loading}>
				<RefreshCw class="size-3.5" />
				{i18n.t('common.reload')}
			</Button>
		</div>
	</div>

	<!-- What was actually scanned, with the caps spelled out: the wall is a
	     bounded sample of the tree, never "all your photos". -->
	{#if loading}
		<p class="text-xs text-muted-foreground" role="status">
			{i18n.t('photos.scanning', { dirs: dirsListed, images: images.length })}
		</p>
	{:else}
		<p class="text-xs text-muted-foreground">
			{i18n.t('photos.summary', {
				dirs: dirsListed,
				maxDirs: PHOTO_SCAN_BUDGET.maxDirs,
				maxDepth: PHOTO_SCAN_BUDGET.maxDepth,
				images: images.length,
				maxImages: PHOTO_SCAN_BUDGET.maxImages
			})}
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

	{#if fatalError}
		<div class="rounded-lg border border-border bg-muted/30 p-4" role="alert">
			<div class="flex items-center gap-2">
				<CircleAlert class="size-4 shrink-0 text-muted-foreground" />
				<p class="text-sm font-medium">{i18n.t('photos.error.title')}</p>
			</div>
			<p class="mt-1 break-words text-sm text-muted-foreground">{fatalError}</p>
			<Button class="mt-3" size="sm" onclick={() => void runScan()}>
				{i18n.t('common.retry')}
			</Button>
		</div>
	{:else if loading && images.length === 0}
		<p class="py-16 text-center text-sm text-muted-foreground" role="status">
			{i18n.t('photos.loading')}
		</p>
	{:else if images.length === 0}
		<div class="flex flex-col items-center justify-center gap-2 py-16 text-center">
			<Images class="size-10 text-muted-foreground" />
			<p class="text-sm font-medium">{i18n.t('photos.empty.title')}</p>
			<p class="max-w-md text-sm text-muted-foreground">
				{i18n.t('photos.empty.body', { path: scopePath })}
			</p>
			<Button class="mt-2" size="sm" onclick={() => (pickerOpen = true)}>
				{i18n.t('photos.chooseFolder')}
			</Button>
		</div>
	{:else}
		<PhotoWall {wall} onOpen={openLightbox} />
	{/if}

	<!-- The grouping rule, in the operator's words: which clock decides a month,
	     and what happens to a photo — or a video — whose camera recorded nothing. -->
	<p class="text-xs text-muted-foreground">{i18n.t('photos.captureNote')}</p>
	<p class="text-xs text-muted-foreground">{i18n.t('photos.thumbnailNote')}</p>
	<!-- Why a video tile has no picture, and which containers are offered: the
	     limit is the browser's decoder, not the engine. -->
	<p class="text-xs text-muted-foreground">{i18n.t('photos.videoNote')}</p>
</div>

<PathPicker
	open={pickerOpen}
	initialPath={root ? `/fs/${root}` : ''}
	title={i18n.t('photos.chooseFolder')}
	onPick={pickScope}
	onClose={() => (pickerOpen = false)} />

{#if lightboxIndex >= 0}
	<PhotoLightbox
		images={wall.images}
		index={lightboxIndex}
		{captures}
		onClose={() => (lightboxPath = null)}
		onIndexChange={setLightboxIndex} />
{/if}
