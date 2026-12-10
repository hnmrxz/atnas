<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import { ChevronLeft, ChevronRight, X } from '@lucide/svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { photoMetadataLines, type PhotoCapture } from '$lib/photo-timeline';
	import {
		clampLightboxIndex,
		lightboxStep,
		photoContentUrl,
		photoPath,
		type PhotoImage
	} from '$lib/photos';

	// Full-screen viewer for one image of the wall.
	//
	// Keyboard reachable by construction, not by hope:
	//   - it is mounted only while open, and it puts focus on the dialog element
	//     (`tabindex="-1"`) so Escape/arrows reach the window handler even if the
	//     user clicked the image rather than a control;
	//   - Escape, ArrowLeft, ArrowRight, Home and End are handled on `window`,
	//     because the focus ring can legitimately be on any of the three buttons;
	//   - previous/next are real design-system buttons with accessible names, so
	//     they are also usable by pointer and by screen reader.
	//
	// The index arithmetic (wrap, clamp) lives in `$lib/photos` and is unit-
	// tested; this component only routes events to it.
	//
	// Below the photo it shows the capture metadata: the date, **which clock that
	// date came from**, the camera, the pixel size and any rotation EXIF asked
	// for. The source row is the point — a restored photo has today's mtime, and
	// the viewer must say "the file's modification time" instead of implying the
	// camera recorded it. `captures` is optional: without it the viewer still
	// shows the honest file-time row.
	//
	// Motion: there is no animation, transition or auto-play here, so there is
	// nothing to gate on `prefers-reduced-motion`.

	interface Props {
		/** Display order of the wall; the lightbox steps through it. */
		images: PhotoImage[];
		/** Current position, clamped below. */
		index: number;
		/** Capture metadata for the wall, keyed by `photoPath()`. */
		captures?: ReadonlyMap<string, PhotoCapture>;
		onClose: () => void;
		onIndexChange: (next: number) => void;
	}

	let { images, index, captures, onClose, onIndexChange }: Props = $props();

	const count = $derived(images.length);
	const current = $derived(images[clampLightboxIndex(index, count)]);
	/** Wrapping is meaningless with one image: say so instead of faking a loop. */
	const single = $derived(count < 2);
	const metadata = $derived(
		current
			? photoMetadataLines(current, captures?.get(photoPath(current)) ?? null)
			: []
	);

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

	function step(delta: number) {
		if (count === 0) return;
		onIndexChange(lightboxStep(index, delta, count));
	}

	function handleKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') {
			event.preventDefault();
			onClose();
			return;
		}
		if (event.key === 'ArrowLeft') {
			event.preventDefault();
			step(-1);
			return;
		}
		if (event.key === 'ArrowRight') {
			event.preventDefault();
			step(1);
			return;
		}
		if (event.key === 'Home') {
			event.preventDefault();
			onIndexChange(clampLightboxIndex(0, count));
			return;
		}
		if (event.key === 'End') {
			event.preventDefault();
			onIndexChange(clampLightboxIndex(count - 1, count));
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
			{#if current}
				<img
					src={photoContentUrl(current)}
					alt={i18n.t('photos.imageAlt', { name: current.name })}
					class="max-h-full max-w-full object-contain" />
			{/if}
		</div>
		{#if metadata.length > 0}
			<!-- The date AND where it came from, side by side: EXIF dates are shown
			     exactly as the camera recorded them, file times as the local
			     modification time. -->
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
	</div>
</div>
