<script lang="ts">
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Button } from '$lib/components/ui/button';
	import { formatBytes } from '$lib/format';
	import type { Filesystem } from '$lib/types';

	/**
	 * Step 4 — storage, read from `fs.list` (the same fact the dashboard
	 * checklist uses for its "create a filesystem" step).
	 *
	 * No create control is duplicated: when there is no filesystem the step links
	 * to the Filesystems page's own create wizard (`?create`, the checklist's
	 * href), and when there is one it reports the free space it actually has.
	 */
	let {
		filesystems = null,
		createHref = '/filesystems?create'
	}: {
		filesystems?: Filesystem[] | null;
		createHref?: string;
	} = $props();

	let freeBytes = $derived(
		(filesystems ?? []).reduce((sum, filesystem) => sum + (filesystem.available_bytes ?? 0), 0)
	);
</script>

<div class="space-y-4">
	<p class="text-sm text-muted-foreground">{i18n.t('welcome.step.storage.body')}</p>

	{#if filesystems === null}
		<p class="text-sm text-muted-foreground" aria-busy="true">{i18n.t('welcome.step.storage.loading')}</p>
	{:else if filesystems.length === 0}
		<div class="rounded-md border border-border bg-muted/30 p-4">
			<h3 class="text-sm font-medium">{i18n.t('welcome.step.storage.emptyTitle')}</h3>
			<p class="mt-1 text-sm text-muted-foreground">{i18n.t('welcome.step.storage.emptyBody')}</p>
			<Button class="mt-3" href={createHref}>{i18n.t('welcome.step.storage.emptyAction')}</Button>
		</div>
	{:else}
		<div class="flex flex-wrap items-baseline justify-between gap-2">
			<h3 class="text-sm font-medium">{i18n.t('welcome.step.storage.presentTitle')}</h3>
			<span class="text-xs text-muted-foreground">
				{i18n.t('welcome.step.storage.presentBody', { count: filesystems.length })}
			</span>
		</div>
		<ul class="divide-y divide-border/60 rounded-md border border-border">
			{#each filesystems as filesystem (filesystem.uuid || filesystem.name)}
				<li class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
					<span class="font-medium">{filesystem.name}</span>
					<span class="font-mono text-xs text-muted-foreground">
						{i18n.t('welcome.step.storage.free', { size: formatBytes(filesystem.available_bytes) })}
					</span>
				</li>
			{/each}
		</ul>
		<div class="flex flex-wrap items-center justify-between gap-2">
			<span class="text-xs text-muted-foreground">
				{i18n.t('welcome.step.storage.totalFree', { size: formatBytes(freeBytes) })}
			</span>
			<Button href="/filesystems" variant="outline" size="sm">{i18n.t('welcome.step.storage.manage')}</Button>
		</div>
	{/if}
</div>
