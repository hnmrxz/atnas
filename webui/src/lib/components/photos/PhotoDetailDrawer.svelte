<script lang="ts">
	/**
	 * The EXIF / image detail drawer (DESKTOP.md R2-06).
	 *
	 * What this is FOR: the viewer (`PhotoLightbox`) already prints the capture
	 * rows under the picture, but a full-bleed viewer has no room for the file
	 * facts and there is no honest place there to say "the engine could not read
	 * this file's metadata". So the detail panel is a normal side drawer, opened
	 * from the viewer:
	 *
	 *   - the file facts the listing already knows — name, path under `/fs`,
	 *     size, and the file's own modification time;
	 *   - the EXIF the engine reported for THIS file (`photo-info`), rendered by
	 *     the same `photoMetadataLines()` the viewer uses, so the two surfaces
	 *     cannot describe one photo differently;
	 *   - and, when the engine has no entry for it, the reason instead of an
	 *     empty table.
	 *
	 * Why the metadata may arrive as a PROP and also be re-read: the wall asks
	 * for up to 200 files in one batch (`photo-info/batch`), and a batch answer
	 * may legitimately be truncated. A photo whose batch entry is missing is
	 * exactly the case where ONE `photo-info` call is worth making, and the view
	 * owns that request — this component is presentation only, so it stays
	 * mountable in the Node test suite with no engine.
	 *
	 * The drawer primitive owns the modal contract (focus trap, scroll lock,
	 * Escape through the dismiss stack, the accessible name), which is why this
	 * component has no backdrop, no key handler and no `aria-modal` of its own.
	 */
	import { Drawer } from '$lib/components/ui/drawer';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { Star } from '@lucide/svelte';
	import { formatBytes, formatDateTime } from '$lib/format';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { photoMetadataLines, type PhotoCapture } from '$lib/photo-timeline';
	import { photoPath, type PhotoImage } from '$lib/photos';

	interface Props {
		/** The photo or video the drawer describes; `null` keeps it closed. */
		image: PhotoImage | null;
		/** EXIF for this file, when the wall's batch (or the single read) had it. */
		capture?: PhotoCapture | null;
		/** The single-file lookup is in flight. */
		loading?: boolean;
		/** Why the single-file lookup failed, already localized by the view. */
		error?: string;
		/** Is this file starred? Omitted: no star is drawn. */
		favorite?: boolean;
		/** Star or unstar this file; omitted together with `favorite`. */
		onToggleFavorite?: (path: string) => void;
		onClose: () => void;
	}

	let {
		image,
		capture = null,
		loading = false,
		error = '',
		favorite,
		onToggleFavorite,
		onClose
	}: Props = $props();

	const open = $derived(image !== null);
	const path = $derived(image ? photoPath(image) : '');
	const rows = $derived(image ? photoMetadataLines(image, capture ?? null) : []);
	const isFavorite = $derived(favorite === true);
</script>

<Drawer
	{open}
	side="right"
	id="photo-detail"
	title={i18n.t('photos.detail.title')}
	description={image?.name ?? ''}
	onOpenChange={(next) => {
		if (!next) onClose();
	}}
>
	{#if image}
		<div class="space-y-4 text-sm">
			{#if favorite !== undefined}
				<Button
					variant={isFavorite ? 'secondary' : 'outline'}
					size="sm"
					aria-pressed={isFavorite}
					aria-label={i18n.t(
						isFavorite ? 'photos.favorite.remove' : 'photos.favorite.add',
						{ name: image.name }
					)}
					onclick={() => {
						if (onToggleFavorite) onToggleFavorite(path);
					}}>
					<Star class="size-3.5" fill={isFavorite ? 'currentColor' : 'none'} />
					{i18n.t(isFavorite ? 'photos.favorite.remove' : 'photos.favorite.add', {
						name: image.name
					})}
				</Button>
			{/if}

			<!-- File facts: what the listing knew before any metadata was read. -->
			<dl class="space-y-1">
				<div class="flex gap-2">
					<dt class="w-28 shrink-0 text-xs text-muted-foreground">{i18n.t('photos.detail.file')}</dt>
					<dd class="min-w-0 break-words font-medium">{image.name}</dd>
				</div>
				<div class="flex gap-2">
					<dt class="w-28 shrink-0 text-xs text-muted-foreground">{i18n.t('photos.detail.path')}</dt>
					<dd class="min-w-0 break-words font-mono text-xs">{path}</dd>
				</div>
				<div class="flex gap-2">
					<dt class="w-28 shrink-0 text-xs text-muted-foreground">{i18n.t('photos.detail.size')}</dt>
					<dd class="min-w-0 tabular-nums">{formatBytes(image.size)}</dd>
				</div>
				<div class="flex gap-2">
					<dt class="w-28 shrink-0 text-xs text-muted-foreground">
						{i18n.t('photos.detail.modified')}
					</dt>
					<dd class="min-w-0">{formatDateTime(image.modified)}</dd>
				</div>
			</dl>

			<!-- EXIF: the camera's own answer, exactly as the viewer prints it. -->
			{#if loading}
				<p class="text-xs text-muted-foreground" role="status">
					{i18n.t('photos.detail.loading')}
				</p>
			{:else if error}
				<p class="text-xs text-muted-foreground" role="alert">{error}</p>
			{:else if rows.length > 0}
				<dl class="space-y-1 border-t border-border pt-3">
					{#each rows as line (line.key)}
						<div class="flex gap-2">
							<dt class="w-28 shrink-0 text-xs text-muted-foreground">{line.label}</dt>
							<dd class="min-w-0 break-words">{line.value}</dd>
						</div>
					{/each}
				</dl>
			{:else}
				<p class="text-xs text-muted-foreground" role="status">
					{i18n.t('photos.detail.noMetadata')}
				</p>
			{/if}

			<div class="border-t border-border pt-3">
				<Badge variant="secondary">{i18n.t('photos.detail.sourceNote')}</Badge>
			</div>
		</div>
	{/if}
</Drawer>
