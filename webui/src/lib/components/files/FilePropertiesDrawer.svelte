<script lang="ts">
	/**
	 * The file-properties DRAWER (DESKTOP.md R2: A9).
	 *
	 * Before R2 the only per-entry inspection surface was the centred permissions
	 * dialog, which answers "may I change this?" and nothing else: no name, no
	 * path, no kind, no size, no timestamp. A desktop file manager answers "what is
	 * this?" with a panel beside the listing, and the listing stays where it was.
	 *
	 * It renders through `$lib/components/ui/drawer` (the R2 unified surface), so
	 * it inherits — instead of re-inventing — the focus trap and focus restore, the
	 * body scroll lock, `role="dialog"` with a real accessible name, and Escape
	 * routed through the project's single dismiss stack: Escape closes this panel,
	 * never the window behind it (DESKTOP.md C7).
	 *
	 * Presentational on purpose. It owns no RPC and no business rule:
	 *   - which rows exist, and which are omitted for lack of engine data, comes
	 *     from `propertyRows()` in `./file-properties` (pure, unit-tested);
	 *   - the stat fetch belongs to the view, which is the one place that talks to
	 *     the engine;
	 *   - the folder-size action is the page's existing on-demand `/api/files/size`
	 *     call, surfaced here as a button rather than a second implementation.
	 *
	 * The permissions EDITOR stays a separate dialog (the task book lists it
	 * separately); this panel only offers a button to open it.
	 */
	import { Calculator, Loader2, ShieldCheck } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import { Drawer } from '$lib/components/ui/drawer';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { canCalculateFolderSize, propertyRows } from './file-properties';
	import type { FolderSizeState, PropertiesEntry, PropertiesStat } from './file-properties';

	interface Props {
		/** The entry under inspection; null closes the drawer. */
		entry: PropertiesEntry | null;
		/** `GET /api/files/stat`'s answer, or null until it arrives. */
		stat: PropertiesStat | null;
		statLoading?: boolean;
		/** Translated refusal when the stat call failed; empty otherwise. */
		statError?: string;
		/** The page's on-demand folder size for this entry. */
		folderSize?: FolderSizeState;
		oncalcfoldersize: () => void;
		onopenpermissions: () => void;
		onclose: () => void;
	}

	let {
		entry = null,
		stat = null,
		statLoading = false,
		statError = '',
		folderSize = undefined,
		oncalcfoldersize,
		onopenpermissions,
		onclose
	}: Props = $props();

	const rows = $derived(entry ? propertyRows({ entry, stat, folderSize }) : []);
	const showCalculate = $derived(!!entry && canCalculateFolderSize(entry.isDir, folderSize));

	/** The row label/value pair, resolving word-values through the catalogue. */
	function valueOf(row: { value: string; valueIsKey?: boolean }): string {
		return row.valueIsKey ? i18n.t(row.value) : row.value;
	}
</script>

<Drawer
	open={entry !== null}
	title={entry?.name ?? ''}
	description={i18n.t('files.properties.title')}
	onOpenChange={(open) => {
		if (!open) onclose();
	}}
>
	{#if entry}
		<dl class="space-y-2 text-sm">
			{#each rows as row (row.key)}
				<div class="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] items-baseline gap-2">
					<dt class="text-xs text-muted-foreground">{i18n.t(row.labelKey)}</dt>
					<dd class="min-w-0 break-all {row.mono ? 'font-mono text-xs' : ''}">{valueOf(row)}</dd>
				</div>
			{/each}
		</dl>

		{#if entry.isDir && (showCalculate || folderSize === 'loading')}
			<div class="mt-4 flex flex-wrap items-center gap-2">
				{#if showCalculate}
					<Button size="sm" variant="outline" class="gap-1" onclick={oncalcfoldersize}>
						<Calculator class="size-3.5" />
						{i18n.t('files.properties.calculateSize')}
					</Button>
				{:else}
					<p class="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
						<Loader2 class="size-3.5 animate-spin" />
						{i18n.t('files.properties.calculating')}
					</p>
				{/if}
			</div>
		{/if}

		{#if statLoading}
			<p class="mt-4 flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
				<Loader2 class="size-3.5 animate-spin" />
				{i18n.t('files.properties.loading')}
			</p>
		{:else if statError}
			<!-- The engine refused the POSIX view (an owner-scoped session, a storage
			     root). Say which fields are missing instead of inventing values. -->
			<div class="mt-4 space-y-1 rounded-md border border-border px-3 py-2">
				<p class="text-xs text-destructive-foreground" role="alert">{statError}</p>
				<p class="text-xs text-muted-foreground">{i18n.t('files.properties.detailsUnavailable')}</p>
			</div>
		{/if}

		<div class="mt-6 flex flex-wrap items-center gap-2 border-t border-border pt-3">
			<Button size="sm" variant="outline" class="gap-1" onclick={onopenpermissions}>
				<ShieldCheck class="size-3.5" />
				{i18n.t('files.perm.action')}
			</Button>
			<Button size="sm" variant="ghost" class="ms-auto" onclick={onclose}>
				{i18n.t('common.close')}
			</Button>
		</div>
	{/if}
</Drawer>
