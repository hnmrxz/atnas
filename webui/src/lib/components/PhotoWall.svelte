<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import { Image as ImageIcon } from '@lucide/svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import {
		photoContentUrl,
		photoMonthLabel,
		photoPath,
		type PhotoImage,
		type PhotoWall
	} from '$lib/photos';
	import {
		nextImageStage,
		thumbnailUrl,
		tileImageSource,
		THUMBNAIL_SIZE,
		type TileImageStage
	} from '$lib/thumbnails';

	// The photo wall grid.
	//
	// Every tile is a design-system `Button` (a real focusable control, so the
	// native-`button` ratchet does not move) whose accessible name is the image's
	// `alt` text — a description ("Photo sunset.jpg"), not the bare filename.
	//
	// A tile loads a 256 px server-rendered thumbnail (`/api/files/thumbnail`,
	// see `$lib/thumbnails.ts`), not the original: the engine decodes once,
	// cover-crops to a square, caches the JPEG on disk and serves it with a long
	// max-age, so the wall fills in without downloading every full-size photo.
	// The lightbox still shows the original bytes. If a thumbnail fails the tile
	// retries the original once and only then shows the type icon.

	interface Props {
		/** What `buildPhotoWall` produced: display order plus month groups. */
		wall: PhotoWall;
		/** Open the lightbox at an index into `wall.images`. */
		onOpen: (index: number) => void;
	}

	let { wall, onOpen }: Props = $props();

	// A tile can fail for reasons the listing cannot know (the file was replaced
	// or deleted since the scan, the session expired, or the engine will not
	// decode the format). Walk thumbnail → original → type icon, once, exactly
	// like the Files grid.
	let stages = $state<Record<string, TileImageStage>>({});

	const gridClass =
		'grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6';

	function stageFor(key: string): TileImageStage {
		return stages[key] ?? 'thumbnail';
	}

	function advance(key: string) {
		stages = { ...stages, [key]: nextImageStage(stageFor(key)) };
	}
</script>

{#snippet tile(image: PhotoImage, at: number)}
	{@const key = photoPath(image)}
	{@const thumbnail = thumbnailUrl(key, THUMBNAIL_SIZE, image.modified)}
	{@const stage = stageFor(key)}
	{@const src = tileImageSource(stage, thumbnail, photoContentUrl(image))}
	<Button
		variant="ghost"
		class="h-auto w-full flex-col items-stretch justify-start gap-0 rounded-lg border border-border p-0 text-left font-normal whitespace-normal"
		title={image.name}
		onclick={() => onOpen(at)}>
		<span
			class="flex aspect-square w-full items-center justify-center overflow-hidden rounded-t-lg bg-muted/30">
			{#if src === null}
				<ImageIcon class="size-8 text-muted-foreground" />
			{:else}
				<img
					{src}
					alt={i18n.t('photos.imageAlt', { name: image.name })}
					loading="lazy"
					decoding="async"
					class="h-full w-full object-cover"
					onerror={() => advance(key)} />
			{/if}
		</span>
	</Button>
{/snippet}

{#if wall.mode === 'grouped'}
	{#each wall.groups as group (group.key)}
		<section class="mb-6" aria-labelledby={`photos-month-${group.key}`}>
			<h2
				id={`photos-month-${group.key}`}
				class="mb-2 text-sm font-semibold text-muted-foreground">
				{photoMonthLabel(group.key)}
			</h2>
			<ul class={gridClass} aria-label={photoMonthLabel(group.key)}>
				{#each group.images as image, offset (photoPath(image))}
					<!-- `group.start` is where this month begins in the wall's flat order,
					     so the tile opens the lightbox at the right position. -->
					<li class="min-w-0">{@render tile(image, group.start + offset)}</li>
				{/each}
			</ul>
		</section>
	{/each}
{:else}
	<!-- Flat fallback: at least one image has no readable modification time, so
	     there are no month headings at all rather than invented ones — and the
	     page says why instead of looking arbitrarily unsorted. -->
	<p class="mb-2 text-xs text-muted-foreground">{i18n.t('photos.flatNotice')}</p>
	<ul class={gridClass} aria-label={i18n.t('photos.wall.label')}>
		{#each wall.images as image, index (photoPath(image))}
			<li class="min-w-0">{@render tile(image, index)}</li>
		{/each}
	</ul>
{/if}
