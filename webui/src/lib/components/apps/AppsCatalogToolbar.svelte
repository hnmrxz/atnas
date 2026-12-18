<script lang="ts">
	/**
	 * AppsCatalogToolbar (v3.4 R167) — the App Center's top toolbar: Install App,
	 * the Catalogue / Runtime view switch and (on the catalogue tab) the single
	 * search box that narrows both the installed strip and the template gallery.
	 *
	 * Presentational only: AppsView owns the view state (tab/search), the
	 * install wizard and every RPC. This component renders the controls and
	 * reports user intent through the callbacks.
	 */
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { i18n } from '$lib/i18n/i18n.svelte';

	let {
		tab,
		search,
		oninstall,
		ontab,
		onsearch
	}: {
		tab: 'catalogue' | 'runtime';
		search: string;
		oninstall: () => void;
		ontab: (tab: 'catalogue' | 'runtime') => void;
		onsearch: (value: string) => void;
	} = $props();
</script>

<div class="mb-4 flex flex-wrap items-center gap-2">
	<Button size="sm" onclick={oninstall}>{i18n.t('apps.installApp')}</Button>
	<div class="seg" role="group" aria-label={i18n.t('apps.viewSwitch')}>
		<Button
			size="sm"
			variant="ghost"
			class="seg-item"
			aria-pressed={tab === 'catalogue'}
			onclick={() => ontab('catalogue')}
			>{i18n.t('apps.tabCatalogue')}</Button
		>
		<Button
			size="sm"
			variant="ghost"
			class="seg-item"
			aria-pressed={tab === 'runtime'}
			onclick={() => ontab('runtime')}
			>{i18n.t('apps.tabRuntime')}</Button
		>
	</div>
	{#if tab === 'catalogue'}
		<!-- The catalogue's filter. Offered whenever the catalogue is the active
		tab: it narrows the installed strip AND marks the gallery, and an app
		centre whose own search is missing is a control the operator cannot
		reach. It used to appear only above three apps, which made it a
		function of the data instead of a function of the tab. -->
		<Input
			type="search"
			class="h-8 w-52"
			aria-label={i18n.t('apps.searchInstalled')}
			placeholder={i18n.t('apps.filterPlaceholder')}
			value={search}
			oninput={(event) => onsearch(event.currentTarget.value)}
		/>
	{/if}
</div>
