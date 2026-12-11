<script lang="ts">
	/**
	 * The share access matrix: principals × shares, with the reason for every
	 * cell and an editor for the cells Samba can actually express.
	 *
	 * The layout decision lives in `$lib/share-access.ts` (`presentationFor`) and
	 * is tested there; this file is markup + the two RPC calls.
	 */
	import { getClient } from '$lib/client';
	import { withToast } from '$lib/toast.svelte';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import { i18n } from '$lib/i18n/i18n.svelte';
	// Editing a cell rewrites a share's `valid_users`, which the SMB tab renders
	// from its own store; refresh it so the two views cannot disagree.
	import { smbRefresh } from '$lib/sharing/smb.svelte';
	import {
		MOBILE_BREAKPOINT,
		SHARE_ACCESS_STATES,
		cellVisual,
		describeCell,
		expressibleTarget,
		modelCaveats,
		principalKindKey,
		presentationFor,
		shareFlags,
		sourceLabelKey,
		summarize,
		targetChoices,
		type AccessCell,
		type ShareAccess,
		type ShareAccessColumn,
		type ShareAccessMatrix,
		type ShareAccessChange,
		type PrincipalRow
	} from '$lib/share-access';

	interface Props {
		/** Whether the session may read the matrix (Admin + unscoped). */
		canRead: boolean;
	}
	let { canRead }: Props = $props();

	const client = getClient();

	let matrix = $state<ShareAccessMatrix | null>(null);
	let loading = $state(true);
	let error = $state<string | null>(null);
	let width = $state(MOBILE_BREAKPOINT);
	let selection = $state<{ principal: string; share: string } | null>(null);
	let saving = $state(false);
	let lastNote = $state<string | null>(null);
	let lastOutcome = $state<'saved' | 'unchanged' | null>(null);

	const presentation = $derived(presentationFor(width));

	let requested = false;
	$effect(() => {
		if (canRead && !requested) {
			requested = true;
			void load();
		}
	});

	// Viewport tracking for the wide/narrow decision. Effects only run in the
	// browser, so this never touches `window` during SSR.
	$effect(() => {
		measure();
		const onResize = () => measure();
		window.addEventListener('resize', onResize);
		return () => window.removeEventListener('resize', onResize);
	});

	async function load() {
		try {
			matrix = await client.call<ShareAccessMatrix>('share.access.matrix');
			error = null;
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		} finally {
			loading = false;
		}
	}

	function measure() {
		if (typeof window !== 'undefined') width = window.innerWidth;
	}

	function selectedCell(): { row: PrincipalRow; column: ShareAccessColumn; cell: AccessCell } | null {
		if (!matrix || !selection) return null;
		const row = matrix.principals.find((p) => p.principal === selection!.principal);
		const column = matrix.shares.find((s) => s.id === selection!.share);
		const cell = row?.cells.find((c) => c.share === selection!.share);
		if (!row || !column || !cell) return null;
		return { row, column, cell };
	}

	async function apply(shareId: string, principal: string, target: ShareAccess) {
		saving = true;
		lastNote = null;
		lastOutcome = null;
		try {
			const change = await withToast<ShareAccessChange>(() =>
				client.call<ShareAccessChange>('share.access.set', {
					id: shareId,
					principal,
					access: target
				})
			);
			if (change) {
				lastOutcome = change.changed ? 'saved' : 'unchanged';
				lastNote = change.note;
				selection = null;
				await load();
				if (change.changed) await smbRefresh();
			}
		} finally {
			saving = false;
		}
	}

	function cellTitle(cell: AccessCell): string {
		const description = describeCell(cell);
		return `${i18n.t(description.labelKey)} · ${i18n.t(description.sourceKey)} — ${description.reason} ${i18n.t(description.portalKey)}`;
	}

	function cellAria(row: PrincipalRow, cell: AccessCell): string {
		return i18n.t('sharing.access.cellAria', {
			principal: row.kind === 'guest' ? i18n.t('sharing.access.kind.guest') : row.principal,
			share: cell.share_name,
			state: i18n.t(cellVisual(cell.access).labelKey),
			source: i18n.t(sourceLabelKey(cell.source))
		});
	}
</script>

<svelte:window onresize={measure} />

<section class="space-y-4">
	<div class="flex flex-wrap items-start justify-between gap-3">
		<div class="min-w-0">
			<h2 class="text-base font-semibold">{i18n.t('sharing.access.title')}</h2>
			<p class="mt-1 max-w-3xl text-sm text-muted-foreground">
				{i18n.t('sharing.access.intro')}
			</p>
		</div>
		<Button size="xs" variant="secondary" onclick={() => void load()} disabled={loading || !canRead}>
			{i18n.t('sharing.access.refresh')}
		</Button>
	</div>

	{#if !canRead}
		<div class="rounded-lg border border-border bg-secondary/30 p-3 text-sm">
			{i18n.t('sharing.access.forbidden')}
		</div>
	{:else if loading}
		<p class="text-sm text-muted-foreground">{i18n.t('sharing.panel.loading')}</p>
	{:else if error}
		<div class="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
			<p class="font-medium">{i18n.t('sharing.access.loadFailed')}</p>
			<p class="mt-1 font-mono text-xs text-muted-foreground">{error}</p>
		</div>
	{:else if matrix}
		<!-- The honesty banner. Every claim here comes from the engine's `model`
		     flags, so the UI cannot drift from the facts it is displaying. -->
		<div class="rounded-lg border border-border bg-secondary/30 p-3">
			<p class="text-sm font-medium">{i18n.t('sharing.access.bannerTitle')}</p>
			<ul class="mt-1 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
				{#each modelCaveats(matrix.model) as key (key)}
					<li>{i18n.t(key)}</li>
				{/each}
			</ul>
			{#if matrix.shares.some((column) => shareFlags(column).narrowMode)}
				<p class="mt-2 text-xs text-muted-foreground">{i18n.t('sharing.access.narrowMode')}</p>
			{/if}
		</div>

		{#if matrix.shares.length === 0 || matrix.principals.length === 0}
			<p class="text-sm text-muted-foreground">{i18n.t('sharing.access.empty')}</p>
		{:else}
			{@const summary = summarize(matrix)}
			<div class="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
				<span class="font-medium text-foreground">{i18n.t('sharing.access.legend')}</span>
				{#each SHARE_ACCESS_STATES as state (state)}
					{@const visual = cellVisual(state)}
					<span class="inline-flex items-center gap-1">
						<span
							class="inline-flex h-5 min-w-6 items-center justify-center rounded border px-1 {visual.className}"
							aria-hidden="true">{visual.glyph || '—'}</span
						>
						{i18n.t(visual.labelKey)}
					</span>
				{/each}
				{#if summary.unknown > 0}
					<span>{i18n.t('sharing.access.unknownCount', { count: summary.unknown })}</span>
				{/if}
			</div>

			{#if selection && selectedCell()}
				{@const picked = selectedCell()!}
				<div class="rounded-lg border border-border bg-background p-3">
					<p class="text-sm font-medium">
						{i18n.t('sharing.access.editing', {
							principal:
								picked.row.kind === 'guest'
									? i18n.t('sharing.access.kind.guest')
									: picked.row.principal,
							share: picked.column.name
						})}
					</p>
					<p class="mt-1 text-xs text-muted-foreground">{picked.cell.reason}</p>
					<div class="mt-2 flex flex-wrap items-center gap-2">
						{#each targetChoices() as target (target)}
							{@const expressible = expressibleTarget(picked.column, picked.cell, target)}
							<Button
								size="xs"
								variant={picked.cell.access === target ? 'default' : 'secondary'}
								disabled={!expressible.allowed || saving || picked.cell.access === target}
								title={expressible.whyKey ? i18n.t(expressible.whyKey) : undefined}
								onclick={() => void apply(picked.column.id, picked.row.principal, target)}
							>
								{i18n.t(cellVisual(target).labelKey)}
							</Button>
						{/each}
						<Button size="xs" variant="ghost" onclick={() => (selection = null)}>
							{i18n.t('common.cancel')}
						</Button>
					</div>
					<ul class="mt-2 space-y-1 text-xs text-muted-foreground">
						{#each targetChoices() as target (target)}
							{@const expressible = expressibleTarget(picked.column, picked.cell, target)}
							{#if !expressible.allowed && expressible.whyKey}
								<li>
									{i18n.t(cellVisual(target).labelKey)}: {i18n.t(expressible.whyKey)}
								</li>
							{/if}
						{/each}
					</ul>
				</div>
			{/if}

			{#if lastOutcome === 'saved'}
				<p class="text-xs font-medium">{i18n.t('sharing.access.saved')}</p>
			{:else if lastOutcome === 'unchanged'}
				<p class="text-xs text-muted-foreground">{i18n.t('sharing.access.noChange')}</p>
			{/if}
			{#if lastNote}
				<div class="rounded-lg border border-border bg-secondary/30 p-2 text-xs">
					{lastNote}
				</div>
			{/if}

			{#if presentation === 'matrix'}
				<!-- Wide: a scrolling grid with the principal column pinned. -->
				<div class="overflow-x-auto rounded-lg border border-border" role="grid" aria-label={i18n.t('sharing.access.title')}>
					<div class="min-w-max">
						<div
							class="grid items-stretch"
							style="grid-template-columns: minmax(9rem, 14rem) repeat({matrix.shares.length}, minmax(4.5rem, 1fr))"
							role="row"
						>
							<div
								class="sticky left-0 z-10 border-b border-border bg-background px-2 py-2 text-xs font-semibold uppercase text-muted-foreground"
								role="columnheader"
							>
								{i18n.t('sharing.access.principal')}
							</div>
							{#each matrix.shares as column (column.id)}
								{@const flags = shareFlags(column)}
								<div
									class="border-b border-l border-border px-1 py-2 text-center"
									role="columnheader"
									title="{column.path} · {flags.forcedUser
										? i18n.t('sharing.access.forcedUser', { name: flags.forcedUser })
										: ''}"
								>
									<span class="block truncate text-xs font-semibold">{column.name}</span>
									<span class="mt-1 flex flex-wrap items-center justify-center gap-1">
										{#if flags.disabled}
											<Badge variant="secondary">{i18n.t('sharing.access.badge.off')}</Badge>
										{:else if flags.readOnly}
											<Badge variant="secondary">{i18n.t('sharing.access.badge.ro')}</Badge>
										{/if}
										{#if flags.guest}
											<Badge variant="secondary">{i18n.t('sharing.access.badge.guest')}</Badge>
										{/if}
									</span>
								</div>
							{/each}
						</div>
						{#each matrix.principals as row (row.principal)}
							<div
								class="grid items-stretch"
								style="grid-template-columns: minmax(9rem, 14rem) repeat({matrix.shares.length}, minmax(4.5rem, 1fr))"
								role="row"
							>
								<div
									class="sticky left-0 z-10 flex items-center gap-1 border-b border-border bg-background px-2 py-2"
									role="rowheader"
								>
									<span class="truncate text-sm">
										{row.kind === 'guest' ? i18n.t('sharing.access.kind.guest') : row.principal}
									</span>
									{#if row.kind !== 'user'}
										<Badge variant="secondary">{i18n.t(principalKindKey(row.kind))}</Badge>
									{/if}
								</div>
								{#each row.cells as cell (cell.share)}
									{@const visual = cellVisual(cell.access)}
									<div class="border-b border-l border-border p-1" role="gridcell">
										<Button
											variant="ghost"
											size="xs"
											class="h-9 w-full rounded border px-1 py-0 {visual.className}"
											title={cellTitle(cell)}
											aria-label={cellAria(row, cell)}
											onclick={() => (selection = { principal: row.principal, share: cell.share })}
										>
											<span class="text-xs font-semibold">{visual.glyph || '—'}</span>
										</Button>
									</div>
								{/each}
							</div>
						{/each}
					</div>
				</div>
				<p class="text-xs text-muted-foreground">{i18n.t('sharing.access.scrollHint')}</p>
			{:else}
				<!-- Narrow: one card per principal. No horizontal scrolling, and the
				     reason for an undecidable cell is printed inline instead of hiding
				     in a tooltip a phone cannot hover. -->
				<div class="space-y-3">
					{#each matrix.principals as row (row.principal)}
						<div class="rounded-lg border border-border">
							<div class="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
								<span class="truncate text-sm font-semibold">
									{row.kind === 'guest' ? i18n.t('sharing.access.kind.guest') : row.principal}
								</span>
								<Badge variant="secondary">{i18n.t(principalKindKey(row.kind))}</Badge>
							</div>
							<ul class="divide-y divide-border">
								{#each row.cells as cell (cell.share)}
									{@const visual = cellVisual(cell.access)}
									<li class="px-3 py-2">
										<div class="flex items-center gap-2">
											<Button
												variant="ghost"
												size="xs"
												class="h-8 w-11 shrink-0 rounded border px-1 py-0 {visual.className}"
												title={cellTitle(cell)}
												aria-label={cellAria(row, cell)}
												onclick={() => (selection = { principal: row.principal, share: cell.share })}
											>
												<span class="text-xs font-semibold">{visual.glyph || '—'}</span>
											</Button>
											<div class="min-w-0 flex-1">
												<span class="block truncate text-sm">{cell.share_name}</span>
												<span class="block text-xs text-muted-foreground">
													{i18n.t(cellVisual(cell.access).labelKey)} ·
													{i18n.t(sourceLabelKey(cell.source))}
												</span>
											</div>
										</div>
										{#if cell.access === 'unknown'}
											<p class="mt-1 text-xs text-muted-foreground">{cell.reason}</p>
										{/if}
									</li>
								{/each}
							</ul>
						</div>
					{/each}
				</div>
			{/if}
		{/if}
	{/if}
</section>
