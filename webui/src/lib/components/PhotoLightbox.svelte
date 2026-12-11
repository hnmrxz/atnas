<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import { ChevronLeft, ChevronRight, Pause, Play, Star, X } from '@lucide/svelte';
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
	// Keyboard reachable by construction, not by hope:
	//   - it is mounted only while open, and it puts focus on the dialog element
	//     (`tabindex="-1"`) so Escape/arrows reach the window handler even if the
	//     user clicked the image rather than a control;
	//   - the key map itself is `lightboxKeyAction()` in `$lib/photo-media.ts` —
	//     Escape, ArrowLeft, ArrowRight, Home, End, and Space/K for a video — so
	//     the policy is unit-tested and this component only routes the answer;
	//   - previous/next/play are real design-system buttons with accessible names,
	//     so they are also usable by pointer and by screen reader.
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
		onClose: () => void;
		onIndexChange: (next: number) => void;
	}

	let {
		images,
		index,
		captures,
		favorites,
		onToggleFavorite,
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

	let dialog = $state<HTMLElement | null>(null);
	let restoreFocus: HTMLElement | null = null;

	$effect(() => {
		if (!dialog) return;
		restoreFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		dialog.focus();
		// Focus goes back where the user left it, so closing with Escape does not
		// dump them at the top of the page.
		return () => restoreFocus?.focus();
	});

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
		event.preventDefault();
		switch (action) {
			case 'close':
				onClose();
				break;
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

<svelte:window onkeydown={handleKeydown} />

<!-- The backdrop is the close target; the dialog inside it carries the
     announced name. Clicking the image or a control never closes (the handler
     only fires when the click landed on the backdrop itself). -->
<div
	class="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-2 sm:p-6"
	role="button"
	tabindex="-1"
	onclick={(event) => {
		if (event.target === event.currentTarget) onClose();
	}}
	onkeydown={(event) => {
		if (event.key === 'Escape') onClose();
	}}>
	<div
		class="flex h-full max-h-full w-full max-w-6xl flex-col"
		role="dialog"
		aria-modal="true"
		aria-label={i18n.t('photos.lightbox.label')}
		tabindex="-1"
		bind:this={dialog}>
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
					onclick={onClose}>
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
