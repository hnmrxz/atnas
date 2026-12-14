<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import { formatSize } from '$lib/files-view';
	import { Image as ImageIcon, Play, Star } from '@lucide/svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import {
		nextTileImageStage,
		photoMediaKind,
		photoTilePlan,
		type PhotoTilePlan
	} from '$lib/photo-media';
	import { photoContentUrl, photoMonthLabel, photoPath, type PhotoImage } from '$lib/photos';
	import { timelineRail, type PhotoTimeline } from '$lib/photo-timeline';
	import { thumbnailUrl, tileImageSource, THUMBNAIL_SIZE, type TileImageStage } from '$lib/thumbnails';

	// The photo wall grid, grouped by capture month.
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
	//
	// Grouping and the rail are decided in `$lib/photo-timeline.ts` from the
	// EXIF capture dates the page fetched in one batch call; this component only
	// renders what that module computed. The month headings are sticky so a long
	// wall always says which month you are looking at, and a wall of two or more
	// months gets a sticky rail to jump between them. Both are plain CSS
	// (`position: sticky`) and a non-animated `scrollIntoView`, so there is no
	// motion for `prefers-reduced-motion` to suppress.
	//
	// The group heading also states, in plain words, how many photos in that
	// month fell back to the file's modification time. A wall that silently mixed
	// camera dates and file dates would look factual while being two-thirds
	// guesswork.
	//
	// VIDEO: a month can hold videos as well as images. A video tile asks the same
	// thumbnail route for a real poster frame — the engine extracts one frame with
	// ffmpeg, cover-crops it and caches it — and draws it with a play badge over
	// it. The `<img>` is ALWAYS the thumbnail url: the plan sets
	// `fallsBackToOriginal: false` for a video, so an error goes thumbnail → icon
	// and never retries the video bytes, which no browser decodes into an image
	// (`nextTileImageStage` enforces that, and the tests assert it). When this
	// build has no ffmpeg, or the file cannot be decoded, the badge alone is the
	// tile, exactly as before. A video's month comes from its file time, because a
	// video has no EXIF; that is the same fallback an image without EXIF uses.
	//
	// CURATION (albums and favourites): the tile also carries a star, because
	// starring is a per-photo act and reaching the lightbox to do it would make a
	// wall of 200 tiles unusable. The star is a SIBLING of the tile button, not a
	// child — a button inside a button is invalid HTML and no screen reader can
	// describe it — so it sits over the picture in the same relative wrapper and
	// has its own accessible name ("Add Photo sunset.jpg to favourites"). In
	// selection mode ("add these to an album") the tile button becomes a real
	// toggle: `aria-pressed` carries the state and the click selects instead of
	// opening the viewer. Both paths are keyboard-reachable because both are
	// ordinary buttons: Tab reaches them, Enter/Space activates them.

	interface Props {
		/** What `buildPhotoTimeline` produced: order, month groups, rail, tally. */
		wall: PhotoTimeline;
		/** Open the lightbox at an index into `wall.images`. */
		onOpen: (index: number) => void;
		/** Favourite paths (`photoPath()` keys). Omitted: no star is drawn. */
		favorites?: ReadonlySet<string>;
		/** Star or unstar one path; omitted with `favorites`. */
		onToggleFavorite?: (path: string) => void;
		/** Selection mode: a tile click selects instead of opening the viewer. */
		selecting?: boolean;
		/** Selected paths, only meaningful while `selecting`. */
		selected?: ReadonlySet<string>;
		/** Toggle one path's selection; required while `selecting`. */
		onToggleSelect?: (path: string) => void;
	}

	let {
		wall,
		onOpen,
		favorites,
		onToggleFavorite,
		selecting = false,
		selected,
		onToggleSelect
	}: Props = $props();

	// A tile can fail for reasons the listing cannot know (the file was replaced
	// or deleted since the scan, the session expired, or the engine will not
	// decode the format). Walk thumbnail → original → type icon, once, exactly
	// like the Files grid.
	let stages = $state<Record<string, TileImageStage>>({});

	const gridClass =
		'grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6';

	const rail = $derived(timelineRail(wall));
	/** One month needs no navigation, and a rail there would be chrome. */
	const showRail = $derived(wall.mode === 'grouped' && rail.length > 1);

	function stageFor(key: string): TileImageStage {
		return stages[key] ?? 'thumbnail';
	}

	/**
	 * One failed `src` moves the tile down its chain. The chain itself is the
	 * tested pure function: a video may never reach `original`, because its
	 * original bytes are the video and an `<img>` pointed at it is a broken
	 * picture, not a poster.
	 */
	function advance(key: string, plan: PhotoTilePlan) {
		stages = { ...stages, [key]: nextTileImageStage(plan, stageFor(key)) };
	}

	/**
	 * Scroll to a month. `scrollIntoView()` with its default (`auto`) behaviour is
	 * an instant jump: nothing to gate behind `prefers-reduced-motion`, and the
	 * sticky heading (`scroll-mt-*`) is not hidden under the top of the page.
	 */
	function jumpTo(key: string) {
		const section = document.getElementById(`photos-month-${key}`);
		section?.scrollIntoView({ block: 'start' });
	}
</script>

{#snippet tile(image: PhotoImage, at: number)}
	{@const key = photoPath(image)}
	{@const plan = photoTilePlan(photoMediaKind(image.name))}
	{@const thumbnail = plan.usesThumbnail ? thumbnailUrl(key, THUMBNAIL_SIZE, image.modified) : null}
	{@const stage = stageFor(key)}
	{@const favorite = favorites?.has(key) ?? false}
	{@const chosen = selecting && (selected?.has(key) ?? false)}
	{@const name = image.name}
	<!-- `src` exists ONLY for a kind that may be an image. A video path must never
	     reach an `<img>`: that is the fake-poster mistake, and it would download
	     part of the video to render a broken image. A video's src is the
	     THUMBNAIL url, and an error walks to `failed` (never `original`). -->
	{@const src = plan.usesThumbnail
		? tileImageSource(stage, thumbnail, photoContentUrl(image))
		: null}
	<div class="group relative">
		<Button
			variant="ghost"
			class="h-auto w-full flex-col items-stretch justify-start gap-0 rounded-lg border p-0 text-left font-normal whitespace-normal {chosen
				? 'border-primary ring-2 ring-primary'
				: 'border-border'}"
			title={name}
			aria-pressed={selecting ? chosen : undefined}
			aria-label={selecting
				? i18n.t(chosen ? 'photos.selection.chosen' : 'photos.selection.choose', { name })
				: plan.showsPlayAffordance
					? i18n.t('photos.video.tileAria', { name })
					: undefined}
			onclick={() => (selecting ? onToggleSelect?.(key) : onOpen(at))}>
			<span
				class="relative flex aspect-square w-full items-center justify-center overflow-hidden rounded-t-lg bg-muted/30">
				{#if src !== null}
					<img
						{src}
						alt={plan.showsPlayAffordance
							? i18n.t('photos.video.posterAlt', { name })
							: i18n.t('photos.imageAlt', { name })}
						loading="lazy"
						decoding="async"
						class="h-full w-full object-cover"
						onerror={() => advance(key, plan)} />
				{/if}
				{#if plan.showsPlayAffordance}
					<!-- The poster is a real frame the engine decoded; the badge over it
					     says "this plays" without pretending the still is the whole item.
					     When no poster is available (no ffmpeg, corrupt file) the same
					     badge is the whole tile, exactly as before. -->
					<span class="absolute inset-0 flex items-center justify-center">
						<span
							class="flex size-11 items-center justify-center rounded-full border border-border bg-background/80">
							<Play class="size-5 text-foreground" fill="currentColor" aria-hidden="true" />
						</span>
					</span>
				{:else if src === null}
					<ImageIcon class="size-8 text-muted-foreground" />
				{/if}
				{#if plan.showsFileLine}
					<!-- The tile also states what the file is — its name and its size. The
					     strip is an overlay, so a video tile keeps the same square as every
					     image tile whether or not a poster frame arrived. -->
					<span class="absolute inset-x-0 bottom-0 flex flex-col gap-0.5 bg-background/85 px-2 py-1">
						<span class="truncate text-xs font-medium">{name}</span>
						<span class="text-xs tabular-nums text-muted-foreground">
							{formatSize(image.size)}
						</span>
					</span>
				{/if}
			</span>
		</Button>
		{#if onToggleFavorite}
			<!-- A sibling, never a nested button: the star stars ONE photo and the
			     tile opens the viewer. `aria-pressed` is the star's state and its
			     accessible name says which way pressing it goes. -->
			<Button
				variant="ghost"
				size="icon-sm"
				class="absolute right-1 top-1 z-10 rounded-full border border-border bg-background/85 transition-opacity {favorite
					? 'text-primary opacity-100'
					: 'text-muted-foreground opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100'}"
				aria-pressed={favorite}
				aria-label={i18n.t(favorite ? 'photos.favorite.remove' : 'photos.favorite.add', {
					name
				})}
				onclick={() => onToggleFavorite?.(key)}>
				<Star class="size-4" fill={favorite ? 'currentColor' : 'none'} />
			</Button>
		{/if}
	</div>
{/snippet}

{#if wall.mode === 'grouped'}
	<div class="flex gap-4">
		{#if showRail}
			<nav
				class="hidden w-28 shrink-0 lg:block"
				aria-label={i18n.t('photos.timeline.label')}>
				<ol class="sticky top-4 space-y-0.5">
					{#each rail as entry (entry.key)}
						<li>
							<Button
								variant="ghost"
								size="sm"
								class="w-full justify-between gap-1 px-2 text-xs font-normal"
								aria-label={i18n.t('photos.timeline.jump', {
									month: photoMonthLabel(entry.key)
								})}
								onclick={() => jumpTo(entry.key)}>
								<span class="truncate">{photoMonthLabel(entry.key)}</span>
								<span class="shrink-0 tabular-nums text-muted-foreground">{entry.count}</span>
							</Button>
						</li>
					{/each}
				</ol>
			</nav>
		{/if}
		<div class="min-w-0 flex-1">
			{#each wall.groups as group (group.key)}
				<section
					class="mb-6 scroll-mt-4"
					aria-labelledby={`photos-month-${group.key}`}>
					<h2
						id={`photos-month-${group.key}`}
						class="sticky top-0 z-10 mb-2 bg-background/95 py-1 text-sm font-semibold text-muted-foreground">
						{photoMonthLabel(group.key)}
					</h2>
					{#if (group.fromMtime ?? 0) > 0}
						<p class="mb-2 text-xs text-muted-foreground">
							{i18n.t('photos.group.mtimeNote', {
								count: group.fromMtime ?? 0,
								total: group.images.length
							})}
						</p>
					{/if}
					<ul class={gridClass} aria-label={photoMonthLabel(group.key)}>
						{#each group.images as image, offset (photoPath(image))}
							<!-- `group.start` is where this month begins in the wall's flat
							     order, so the tile opens the lightbox at the right position. -->
							<li class="min-w-0">{@render tile(image, group.start + offset)}</li>
						{/each}
					</ul>
				</section>
			{/each}
		</div>
	</div>
{:else}
	<!-- Flat fallback: at least one image has neither an EXIF date nor a readable
	     modification time, so there are no month headings at all rather than
	     invented ones — and the page says why instead of looking arbitrarily
	     unsorted. -->
	<p class="mb-2 text-xs text-muted-foreground">{i18n.t('photos.flatNotice')}</p>
	<ul class={gridClass} aria-label={i18n.t('photos.wall.label')}>
		{#each wall.images as image, index (photoPath(image))}
			<li class="min-w-0">{@render tile(image, index)}</li>
		{/each}
	</ul>
{/if}
