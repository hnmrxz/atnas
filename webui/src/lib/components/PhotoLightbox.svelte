<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import { Drawer } from '$lib/components/ui/drawer';
	import { ChevronLeft, ChevronRight, Info, Pause, Play, Star, X } from '@lucide/svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import {
		lightboxKeyAction,
		photoMediaKind,
		videoMetadataFrom,
		videoMetadataLines,
		type VideoMetadata
	} from '$lib/photo-media';
	import { photoMetadataLines, type PhotoCapture } from '$lib/photo-timeline';
	import {
		clampLightboxIndex,
		lightboxStep,
		photoContentUrl,
		photoPath,
		type PhotoImage
	} from '$lib/photos';

	// Full-screen viewer for one item of the wall — a photo, or a video.
	//
	// Migrated (R2-06) onto the unified `ui/drawer` primitive in its `full`
	// variant. The old surface was a hand-rolled `fixed inset-0` overlay with a
	// backdrop `keydown` handler AND a `svelte:window` listener — two Escape
	// listeners for one surface, which is the defect the dismiss stack exists to
	// remove. What the primitive now owns:
	//
	//   - Escape: it goes to the top of the dismiss stack, not to this component.
	//     The viewer registers while open and unregisters on close and on unmount.
	//   - the focus trap, the body scroll lock, `role="dialog"` +
	//     `aria-modal="true"` (a viewer really does block the page) and the focus
	//     return on close, so Escape does not dump the operator at the top of the
	//     wall.
	//
	// What stays here is what a *viewer* decides: which item is on screen, which
	// key means "next", and the capture metadata under the picture. The
	// mount/unmount contract is unchanged (`{#if lightboxIndex >= 0}` on the photos
	// page), so the drawer starts open and closing calls `onClose`.
	//
	// Keyboard reachable by construction, not by hope: the key map itself is
	// `lightboxKeyAction()` in `$lib/photo-media.ts` — Escape, ArrowLeft,
	// ArrowRight, Home, End, and Space/K for a video — so the policy is unit-tested
	// and this component only routes the answer. Escape is filtered out below: it
	// belongs to the surface, not to the key map.
	//
	// The index arithmetic (wrap, clamp) lives in `$lib/photos` and is unit-
	// tested; this component only routes events to it.
	//
	// Below the item it shows the capture metadata: the date, **which clock that
	// date came from**, the camera, the pixel size and any rotation EXIF asked
	// for. The source row is the point — a restored photo has today's mtime, and
	// the viewer must say "the file's modification time" instead of implying the
	// camera recorded it. `captures` is optional: without it the viewer still
	// shows the honest file-time row.
	//
	// VIDEO playback decisions:
	//   - The native `<video controls>` element does the playing, seeking and
	//     fullscreening. Seeking works because `/api/files/content` already honours
	//     HTTP Range (`Accept-Ranges: bytes`, 206, `Content-Range`), so no engine
	//     work and no second player implementation is involved. `MediaPreview` was
	//     read first and NOT reused: it is a Files-page inspector built around a
	//     mediabunny probe, an AC3 WebAudio decoder, a diagnostics panel and native
	//     select/input controls of its own (which the design-system ratchet counts).
	//     Dragging that into a lightbox would import a decoder stack and a second
	//     set of controls into a viewer that must stay a two-button dialog.
	//   - NO autoplay. Autoplay with sound is hostile, and muted autoplay would
	//     start a download the user did not ask for; the user presses play.
	//   - `preload="metadata"` on THIS one element (not on the wall's tiles) is
	//     what makes the duration/dimensions rows possible before playback: the
	//     browser fetches the container header of the single file the user opened.
	//   - Duration and pixel size are read from `loadedmetadata` and keyed by the
	//     path they were read for, so stepping to the next item never shows the
	//     previous video's numbers.
	//
	// Motion: there is no animation or transition here, so there is nothing to
	// gate on `prefers-reduced-motion`.

	interface Props {
		/** Display order of the wall; the lightbox steps through it. */
		images: PhotoImage[];
		/** Current position, clamped below. */
		index: number;
		/** Capture metadata for the wall, keyed by `photoPath()`. */
		captures?: ReadonlyMap<string, PhotoCapture>;
		/** Favourite paths (`photoPath()` keys). Omitted: no star is drawn. */
		favorites?: ReadonlySet<string>;
		/** Star or unstar the photo on screen; omitted with `favorites`. */
		onToggleFavorite?: (path: string) => void;
		/** Open the EXIF / detail drawer for the item on screen; omitted = no button. */
		onDetails?: (image: PhotoImage) => void;
		onClose: () => void;
		onIndexChange: (next: number) => void;
	}

	let {
		images,
		index,
		captures,
		favorites,
		onToggleFavorite,
		onDetails,
		onClose,
		onIndexChange
	}: Props = $props();

	const count = $derived(images.length);
	const current = $derived(images[clampLightboxIndex(index, count)]);
	/** Wrapping is meaningless with one image: say so instead of faking a loop. */
	const single = $derived(count < 2);
	const kind = $derived(current ? photoMediaKind(current.name) : 'other');
	const isVideo = $derived(kind === 'video');
	/** Path of the item on screen; also the key the player's metadata is filed under. */
	const currentPath = $derived(current ? photoPath(current) : null);
	/** Whether the item on screen is starred; the star is the same state as the tile's. */
	const currentFavorite = $derived(currentPath !== null && (favorites?.has(currentPath) ?? false));

	/** The one video element, when the current item is a video. */
	let player = $state<HTMLVideoElement | null>(null);
	let playing = $state(false);
	/** What `loadedmetadata` reported, and which path it was reported for. */
	let videoInfo = $state<{ path: string; media: VideoMetadata } | null>(null);
	let playbackError = $state(false);
	/** Set when the still image cannot be decoded (HEIC/HEIF today). */
	let imageFailed = $state(false);

	const videoRows = $derived(
		videoInfo && videoInfo.path === currentPath ? videoMetadataLines(videoInfo.media) : []
	);
	const metadata = $derived([
		...(current ? photoMetadataLines(current, captures?.get(photoPath(current)) ?? null) : []),
		...videoRows
	]);

	// `open` starts true: the photos page mounts this component only while an item
	// is selected (`{#if lightboxIndex >= 0}`), so mounting IS opening. The drawer
	// closes itself (X button, backdrop press) and tells the page through
	// `onClose`; the page unmounts it, exactly as before.
	let open = $state(true);

	function closeLightbox() {
		open = false;
		onClose();
	}

	// Stepping to another item must not carry the previous video's playback state
	// or its duration: the element is reused with a new `src`.
	let lastPath: string | null = null;
	$effect(() => {
		if (currentPath === lastPath) return;
		lastPath = currentPath;
		playing = false;
		playbackError = false;
		imageFailed = false;
		videoInfo = null;
	});

	function step(delta: number) {
		if (count === 0) return;
		onIndexChange(lightboxStep(index, delta, count));
	}

	async function togglePlayback() {
		const element = player;
		if (!element) return;
		if (!element.paused) {
			element.pause();
			return;
		}
		try {
			await element.play();
		} catch {
			// A rejected play() is a codec/permission answer from the browser, not a
			// crash: the viewer says it could not play the file.
			playbackError = true;
		}
	}

	function readVideoMetadata(event: Event) {
		const element = event.currentTarget;
		if (typeof HTMLVideoElement === 'undefined' || !(element instanceof HTMLVideoElement)) return;
		const media = videoMetadataFrom(element);
		videoInfo = media && currentPath ? { path: currentPath, media } : null;
	}

	function handleKeydown(event: KeyboardEvent) {
		const action = lightboxKeyAction(event.key, {
			isVideo,
			targetIsMedia:
				typeof HTMLMediaElement !== 'undefined' && event.target instanceof HTMLMediaElement,
			targetIsButton:
				typeof HTMLButtonElement !== 'undefined' && event.target instanceof HTMLButtonElement
		});
		if (action === 'none') return;
		if (action === 'close') {
			// Escape belongs to the surface (the drawer's dismiss-stack gate), not to
			// this router. Handling it here as well is what produced two Escape
			// listeners for one lightbox before the migration; the key map keeps the
			// `close` answer so it stays unit-testable and reusable.
			return;
		}
		event.preventDefault();
		switch (action) {
			case 'previous':
				step(-1);
				break;
			case 'next':
				step(1);
				break;
			case 'first':
				onIndexChange(clampLightboxIndex(0, count));
				break;
			case 'last':
				onIndexChange(clampLightboxIndex(count - 1, count));
				break;
			case 'togglePlayback':
				void togglePlayback();
				break;
		}
	}
</script>

<!-- The viewer is the unified modal surface: `ui/drawer` in its `full` variant.
     Escape, the focus trap, the scroll lock and the accessible name are the
     primitive's; this component renders the item and routes the arrow keys.

     `showHeader={false}` because the toolbar below IS the header; the drawer still
     renders a screen-reader-only title, so the dialog is never announced as a
     nameless "dialog". -->
<Drawer
	bind:open
	side="full"
	id="photo-lightbox"
	title={i18n.t('photos.lightbox.label')}
	showHeader={false}
	overlayClass="bg-black/80"
	class="border-0 bg-black/95 text-white"
	bodyClass="flex min-h-0 flex-1 flex-col overflow-hidden p-0"
	onOpenChange={(next) => {
		if (!next) onClose();
	}}
>
	<div
		role="presentation"
		class="flex min-h-0 flex-1 flex-col p-2 sm:p-6"
		onkeydown={handleKeydown}
		onclick={(event) => {
			// The empty area around the item closes, exactly as the old backdrop did.
			// A click that lands on a control or on the picture itself does nothing.
			if (event.target === event.currentTarget) closeLightbox();
		}}
	>
		<div class="mx-auto flex h-full min-h-0 w-full max-w-6xl flex-col">
			<div class="flex shrink-0 items-center justify-between gap-2 pb-2">
				<p class="min-w-0 truncate text-xs text-white/80">{current?.name ?? ''}</p>
				<div class="flex shrink-0 items-center gap-1">
					<span class="px-1 text-xs tabular-nums text-white/80">
						{clampLightboxIndex(index, count) + 1} / {count}
					</span>
					{#if current && currentPath && onToggleFavorite}
						<!-- Starring used to be reachable only from the wall; the viewer is
						     where a photo is actually being looked at, so it belongs here too.
						     A real button: labelled, keyboard reachable, and `aria-pressed`
						     carries the on/off state. -->
						<Button
							variant="ghost"
							size="icon-sm"
							class="text-white hover:text-white/80"
							aria-pressed={currentFavorite}
							aria-label={i18n.t(
								currentFavorite ? 'photos.favorite.remove' : 'photos.favorite.add',
								{ name: current.name }
							)}
							onclick={() => onToggleFavorite?.(currentPath)}>
							<Star class="size-4" fill={currentFavorite ? 'currentColor' : 'none'} />
						</Button>
					{/if}
					{#if current && onDetails}
						<!-- The detail drawer is the room the viewer does not have: file facts
						     plus the EXIF the engine reported, without turning the viewer into a
						     table. It is a sibling drawer, so the dismiss stack still owns Escape. -->
						<Button
							variant="ghost"
							size="icon-sm"
							class="text-white hover:text-white/80"
							aria-label={i18n.t('photos.detail.show')}
							onclick={() => onDetails(current)}>
							<Info class="size-4" />
						</Button>
					{/if}
					{#if isVideo}
						<!-- A labelled control for the same action Space/K performs, so
						     play/pause does not depend on the browser's shadow-DOM controls. -->
						<Button
							variant="ghost"
							size="icon-sm"
							class="text-white hover:text-white/80"
							aria-label={i18n.t(playing ? 'photos.video.pause' : 'photos.video.play')}
							onclick={() => void togglePlayback()}>
							{#if playing}
								<Pause class="size-4" />
							{:else}
								<Play class="size-4" />
							{/if}
						</Button>
					{/if}
					<Button
						variant="ghost"
						size="icon-sm"
						class="text-white hover:text-white/80"
						aria-label={i18n.t('photos.lightbox.previous')}
						disabled={single}
						onclick={() => step(-1)}>
						<ChevronLeft class="size-4" />
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						class="text-white hover:text-white/80"
						aria-label={i18n.t('photos.lightbox.next')}
						disabled={single}
						onclick={() => step(1)}>
						<ChevronRight class="size-4" />
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						class="text-white hover:text-white/80"
						aria-label={i18n.t('common.close')}
						onclick={closeLightbox}>
						<X class="size-4" />
					</Button>
				</div>
			</div>
			<div class="flex min-h-0 flex-1 items-center justify-center">
				{#if current && isVideo}
					<!-- No autoplay, and no `poster`: the engine cannot decode a frame, and
					     this is the one place where reading the container header is worth
					     it (`preload="metadata"` feeds the duration rows below). The
					     element is labelled, and its native controls are keyboard
					     operable; the caption-track rule is suppressed because the
					     engine never has a subtitle track to point at. -->
					<!-- svelte-ignore a11y_media_has_caption -->
					<video
						bind:this={player}
						src={photoContentUrl(current)}
						controls
						playsinline
						preload="metadata"
						aria-label={i18n.t('photos.video.playerAria', { name: current.name })}
						class="max-h-full max-w-full object-contain"
						onloadedmetadata={readVideoMetadata}
						onplay={() => (playing = true)}
						onpause={() => (playing = false)}
						onended={() => (playing = false)}
						onerror={() => (playbackError = true)}></video>
				{:else if current}
					{#if imageFailed}
						<!-- HEIC/HEIF: the date and size are readable, the pixels are not (no
						     licence-compatible HEVC decoder). Offer the file instead of a
						     broken image. -->
						<div class="text-center" role="status">
							<p class="text-sm text-white/80">{i18n.t('photos.imageUnsupported')}</p>
							<a
								class="mt-2 inline-block text-sm text-white underline"
								href={photoContentUrl(current)}
								download={current.name}>
								{i18n.t('files.preview.download')}
							</a>
						</div>
					{:else}
						<img
							src={photoContentUrl(current)}
							alt={i18n.t('photos.imageAlt', { name: current.name })}
							class="max-h-full max-w-full object-contain"
							onerror={() => (imageFailed = true)} />
					{/if}
				{/if}
			</div>
			{#if playbackError}
				<p class="shrink-0 pt-1 text-center text-xs text-white/80" role="alert">
					{i18n.t('photos.video.playbackFailed')}
				</p>
			{/if}
			{#if metadata.length > 0}
				<!-- The date AND where it came from, side by side: EXIF dates are shown
				     exactly as the camera recorded them, file times as the local
				     modification time. For a video the duration and pixel size the
				     browser reported join them, and never appear for an item that has
				     not been opened/decoded yet. -->
				<dl
					class="grid shrink-0 grid-cols-2 gap-x-4 gap-y-1 pt-2 text-xs sm:grid-cols-3 lg:grid-cols-5">
					{#each metadata as line (line.key)}
						<div class="min-w-0">
							<dt class="text-white/50">{line.label}</dt>
							<dd class="truncate text-white/80">{line.value}</dd>
						</div>
					{/each}
				</dl>
			{/if}
			<p class="shrink-0 pt-2 text-center text-xs text-white/60">
				{i18n.t('photos.lightbox.hint')}
			</p>
			{#if isVideo}
				<p class="shrink-0 text-center text-xs text-white/60">{i18n.t('photos.video.hint')}</p>
			{/if}
		</div>
	</div>
</Drawer>
