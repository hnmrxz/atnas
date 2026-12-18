<script lang="ts">
	/**
	 * The official-template gallery: the application centre's CATALOGUE.
	 *
	 * Presentational (props in, `onPick` out) for two reasons: the catalogue's
	 * states — populated, filtered, no match, empty, one broken template — would
	 * otherwise be untestable, and the view already owns enough form state that
	 * inlining the gallery would bury it.
	 *
	 * R2 note (DESKTOP.md C4): this component is now rendered in TWO places from
	 * ONE implementation — as the catalogue of `/apps` (and of its desktop
	 * window), and as the template picker inside the install wizard's first step.
	 * That is deliberate reuse rather than two galleries: the category chips, the
	 * bilingual search, the installed markers and the update-from-template
	 * lifecycle are the same code whichever surface shows them.
	 *
	 * Filtering, not hiding: `category` and the search query narrow the cards but
	 * never drop an invalid template from the library. A broken template stays
	 * visible with its `problems`, so an operator can see that the library broke
	 * instead of the store silently shrinking (which is exactly what a store must
	 * never do).
	 *
	 * Search matches both locales at once (`templateMatchesQuery`), so "photo"
	 * and "相册" find the same template whichever language the UI is in. The
	 * input is debounced because the library is rendered from `apps.template.list`
	 * and a per-keystroke re-group is work nobody asked for; Escape clears it.
	 *
	 * Installed state is PROVEN or absent, never guessed — see the long note on
	 * `matchInstalledApps` in `$lib/app-templates`. The proof is the engine's
	 * persisted `template_id` on each app record (`App.template_id`): the id
	 * survives a restart because `atnas-apps` stores it with the compose project,
	 * so the markers this gallery shows are correct after a reload, not only in
	 * the visit that watched the install. A card whose template no app references
	 * carries the neutral "link unknown" state.
	 *
	 * "Update from template" needs one more piece of proof: the same record must
	 * carry `template_params`, the resolved parameter map the install rendered.
	 * Both are written by `apps.template.install` and read back by `apps.list`.
	 * Without the parameter map an update could only re-render the template's
	 * current defaults, which would silently reset the app's host ports and bind
	 * paths — so such an app is marked installed but not updatable, and the card
	 * says why. The button emits the app name only; the page owns the
	 * `apps.template.update` RPC and the engine owns every refusal.
	 */
	import { onDestroy } from 'svelte';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { Input } from '$lib/components/ui/input';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import EmptyState from '$lib/components/ui/empty-state.svelte';
	import {
		categoriesOf,
		countTemplatesByCategory,
		filterTemplatesByCategory,
		filterTemplatesByQuery,
		groupTemplatesByCategory,
		hardwareAccelKey,
		humanizeCategory,
		knownCategoryKey,
		localized,
		matchInstalledApps,
		matchUpdatableApps,
		templateUpdatePreview,
		type AppTemplate,
		type InstalledAppRef,
		type TemplateInstallRecord,
		type TemplateLibraryState,
		type TemplateLibraryUnavailableReason,
		type TemplateUpdatePreview,
	} from '$lib/app-templates';

	interface Props {
		templates: AppTemplate[];
		/** Data state of the template library (`loading` while the list loads). */
		library: TemplateLibraryState;
		/** Why `library` is `unavailable`; selects the explanation shown. */
		reason?: TemplateLibraryUnavailableReason;
		/** Called with the template the operator chose to create. */
		onPick: (template: AppTemplate) => void;
		/** True while the Docker runtime is down: templates stay readable, the
		 *  create buttons do not promise an install that will fail. */
		disabled?: boolean;
		/** The engine's app records from `apps.list` — the source of truth for
		 *  both "this app exists" and "this app came from template T"
		 *  (`template_id`), and (with `template_params`) for "this app can be
		 *  updated from T". The page passes its `App[]` straight through. */
		installedApps?: InstalledAppRef[];
		/** Template→app links seen in `apps.template.install` results. Only a
		 *  compatibility fallback for an engine whose app record has no
		 *  `template_id`; the persisted record on the app is what survives a
		 *  reload. Absent/empty means "nothing extra is proven". */
		installRecords?: TemplateInstallRecord[];
		/** Reveal one app in the page's installed list (scroll + filter). */
		onRevealApp?: (name: string) => void;
		/** Re-deploy one app from its template (`apps.template.update`). The page
		 *  owns the RPC; the gallery only names the app, so it stays free of
		 *  transport concerns. */
		onUpdate?: (appName: string) => void;
		/** App name whose update is running, so its button cannot be clicked
		 *  twice. */
		updating?: string | null;
		/** The engine's refusal message per app, kept on the card so the exact
		 *  text (which names the offending parameter) is readable. */
		updateErrors?: Record<string, string>;
		/** Seeds the search field (deep link, SSR test). Initial value only. */
		initialQuery?: string;
		/**
		 * The query the CARDS are filtered by, when the page owns the field.
		 *
		 * The app centre puts one search box in its toolbar, above both the
		 * installed strip and this gallery, so a second input in the same tab would
		 * be two ways to filter one list. Passing `query` makes this component a
		 * controlled filter: the page's box is the only input and these cards follow
		 * it. Undefined = this gallery owns its own field, which is what the install
		 * wizard's source picker wants.
		 */
		query?: string;
		/** Draw the gallery's own search field. Default true; false when controlled. */
		showSearch?: boolean;
		/**
		 * Catalog key for the card's primary action.
		 *
		 * The catalogue's action is "Create" (it starts an install), but the same
		 * gallery is the install wizard's source picker, where the click only
		 * SELECTS the template and the wizard's footer starts the install. Same
		 * component, honest label — the only consumer-specific string.
		 */
		pickLabelKey?: string;
	}

	let {
		templates,
		library,
		reason,
		onPick,
		disabled = false,
		installedApps = [],
		installRecords = [],
		onRevealApp,
		onUpdate,
		updating = null,
		updateErrors = {},
		initialQuery = '',
		query: controlledQuery = undefined,
		showSearch = true,
		pickLabelKey = 'apps.templates.create',
	}: Props = $props();

	/** Long enough to swallow typing, short enough to feel immediate. */
	const SEARCH_DEBOUNCE_MS = 150;

	let category = $state('all');
	// v3 (R76): the App Center's state chips. "Recommended" has no source in the
	// template payload (no recommended flag, no usage data) so it is not offered —
	// an empty fake tab would be a lie. Installed / Updatable are PROVEN from the
	// same derivations the cards already use.
	type CenterState = 'all' | 'installed' | 'updatable';
	let centerState = $state<CenterState>('all');

	/**
	 * The seed, read through a function on purpose: `initialQuery` is documented
	 * as an initial value (a deep link or an SSR test), so this is the one read
	 * of the prop and the input owns the state from then on. Reading it directly
	 * in the `$state` initializer would make svelte-check warn that a prop is
	 * being captured locally; here the capture is the intent.
	 */
	function seedQuery(): string {
		return initialQuery ?? '';
	}

	/** What the input shows. */
	let query = $state(seedQuery());
	/** What the cards are filtered by — `query` after the debounce. */
	let appliedQuery = $state(seedQuery());

	/**
	 * The filter actually applied to the cards.
	 *
	 * Controlled (`controlledQuery` provided): the page's field owns it, so it
	 * applies immediately — the semantics are "the box above these cards narrows
	 * them". Uncontrolled: this component's own field, debounced.
	 */
	const filterQuery = $derived(controlledQuery === undefined ? appliedQuery : controlledQuery);
	let debounceTimer: ReturnType<typeof setTimeout> | undefined;

	const categories = $derived(categoriesOf(templates));
	/** Counts follow the query; the category list does not, so the chips do not
	 *  reshuffle under the operator's finger while typing. */
	const counts = $derived(countTemplatesByCategory(templates, filterQuery));
	const matching = $derived(filterTemplatesByQuery(templates, filterQuery));
	/** Proven installed apps per template id. Only proven entries appear. */
	const installedByTemplate = $derived.by(() => {
		const map = new Map<string, string[]>();
		for (const template of templates) {
			const state = matchInstalledApps(template.id, installedApps, installRecords);
			if (state.kind === 'installed') map.set(template.id, state.apps);
		}
		return map;
	});
	/**
	 * Per template id, the apps whose install recorded its parameters — the only
	 * apps that may be re-rendered safely. `templateUpdatePreview` is null for
	 * everything else, so an app linked by an older engine (id, no params) never
	 * gets an update button: re-rendering it would substitute the template's
	 * defaults and silently move the app's ports and data.
	 */
	const updatableByTemplate = $derived.by(() => {
		const map = new Map<string, TemplateUpdatePreview[]>();
		// `installRecords` is a fallback for the installed MARKER only; an update
		// needs the persisted parameter map on the app record itself.
		for (const template of templates) {
			const previews: TemplateUpdatePreview[] = [];
			for (const name of matchUpdatableApps(template.id, installedApps)) {
				const app = installedApps.find((candidate) => (candidate.name ?? '').trim() === name);
				if (!app) continue;
				const preview = templateUpdatePreview(template, app);
				if (preview) previews.push(preview);
			}
			if (previews.length > 0) map.set(template.id, previews);
		}
		return map;
	});
	const visible = $derived(filterTemplatesByCategory(matching, category));
	const stateCounts = $derived({
		all: visible.length,
		installed: visible.filter((template) => installedByTemplate.has(template.id)).length,
		updatable: visible.filter((template) => updatableByTemplate.has(template.id)).length
	});
	const stateVisible = $derived(
		centerState === 'all'
			? visible
			: centerState === 'installed'
				? visible.filter((template) => installedByTemplate.has(template.id))
				: visible.filter((template) => updatableByTemplate.has(template.id))
	);
	const groups = $derived(
		groupTemplatesByCategory(stateVisible, i18n.locale, {
			isInstalled: (template) => installedByTemplate.has(template.id),
		}),
	);
	/** Trimmed query actually applied; '' when the search field is clear. */
	const activeQuery = $derived(filterQuery.trim());

	// A category that no longer exists (list refreshed, template library
	// changed under us) must not leave the gallery filtered to nothing.
	$effect(() => {
		if (category !== 'all' && !categories.includes(category)) category = 'all';
	});

	onDestroy(() => {
		if (debounceTimer) clearTimeout(debounceTimer);
	});

	function onSearchInput(value: string) {
		query = value;
		if (debounceTimer) clearTimeout(debounceTimer);
		debounceTimer = setTimeout(() => {
			debounceTimer = undefined;
			appliedQuery = query;
		}, SEARCH_DEBOUNCE_MS);
	}

	/** Escape (and the "no match" action) clears the query immediately: a
	 *  debounce on the way out would leave the empty result on screen. */
	function clearSearch() {
		if (debounceTimer) {
			clearTimeout(debounceTimer);
			debounceTimer = undefined;
		}
		query = '';
		appliedQuery = '';
	}

	function onSearchKeydown(event: KeyboardEvent) {
		if (event.key !== 'Escape') return;
		if (!query && !appliedQuery) return;
		event.preventDefault();
		clearSearch();
	}

	function categoryLabel(id: string): string {
		if (!id) return i18n.t('apps.templates.categoryOther');
		const key = knownCategoryKey(id);
		return key ? i18n.t(key) : humanizeCategory(id);
	}

	/** "媒体 2" — what is behind a chip, before clicking it. */
	function chipLabel(id: string, count: number): string {
		return i18n.t('apps.templates.chipCount', { label: categoryLabel(id), count });
	}

	/** The "All" chip keeps its own label and carries the total match count. */
	function allChipLabel(count: number): string {
		return i18n.t('apps.templates.chipCount', {
			label: i18n.t('apps.templates.allCategories'),
			count,
		});
	}
</script>

<section class="mt-1">
		<div class="mb-3">
			<h3 class="text-[0.9375rem] font-semibold tracking-tight">{i18n.t('apps.templates.title')}</h3>
			<p class="meta max-w-[80ch]">{i18n.t('apps.templates.subtitle')}</p>
		</div>

		{#if library === 'loading'}
			<p class="text-sm text-muted-foreground" aria-busy="true">{i18n.t('apps.templates.loading')}</p>
		{:else if library === 'unavailable'}
			<!-- Older appliance: there is no library to search, so there is no
			     search box either — a filter over nothing is a broken control. -->
			<div class="rounded-md border border-border p-4">
				<p class="font-medium">{i18n.t('apps.templates.unavailableTitle')}</p>
				<p class="mt-1 text-sm text-muted-foreground">
					{reason === 'missing_method'
						? i18n.t('apps.templates.unavailableMethodBody')
						: i18n.t('apps.templates.unavailableBody')}
				</p>
			</div>
		{:else if templates.length === 0}
			<div class="rounded-md border border-border">
				<EmptyState
					compact
					title={i18n.t('apps.templates.emptyTitle')}
					body={i18n.t('apps.templates.emptyBody')}
				/>
			</div>
		{:else}
			{#if showSearch}
				<div class="mb-3 flex flex-wrap items-center gap-2" role="search">
					<Input
						type="search"
						class="h-8 w-full max-w-xs"
						aria-label={i18n.t('apps.templates.searchLabel')}
						placeholder={i18n.t('apps.templates.searchPlaceholder')}
						value={query}
						oninput={(event) => onSearchInput(event.currentTarget.value)}
						onkeydown={onSearchKeydown}
					/>
					{#if query}
						<Button size="xs" variant="outline" onclick={clearSearch}>
							{i18n.t('apps.templates.searchClear')}
						</Button>
					{/if}
				</div>
			{/if}

			{#if categories.length > 1}
				<div class="seg mb-4 flex-wrap" role="group" aria-label={i18n.t('apps.templates.filterLabel')}>
					<Button
						size="xs"
						variant="ghost"
						class="seg-item"
						aria-pressed={category === 'all'}
						onclick={() => (category = 'all')}
					>{allChipLabel(counts.all)}</Button>
					{#each counts.categories as id (id)}
						<Button
							size="xs"
							variant="ghost"
							class="seg-item"
							aria-pressed={category === id}
							onclick={() => (category = id)}
						>{chipLabel(id, counts.byCategory[id] ?? 0)}</Button>
					{/each}
				</div>
			{/if}

			<div class="mb-3 flex flex-wrap items-center gap-1.5" role="group" aria-label={i18n.t('apps.templates.stateLabel')}>
				<Button size="xs" variant="ghost" class="seg-item" aria-pressed={centerState === 'all'} onclick={() => (centerState = 'all')}>
					{i18n.t('apps.templates.stateAll')} ({stateCounts.all})
				</Button>
				<Button size="xs" variant="ghost" class="seg-item" aria-pressed={centerState === 'installed'} onclick={() => (centerState = 'installed')}>
					{i18n.t('apps.templates.stateInstalled')} ({stateCounts.installed})
				</Button>
				<Button size="xs" variant="ghost" class="seg-item" aria-pressed={centerState === 'updatable'} onclick={() => (centerState = 'updatable')}>
					{i18n.t('apps.templates.stateUpdatable')} ({stateCounts.updatable})
				</Button>
			</div>

			{#if stateVisible.length === 0}
				<div class="rounded-md border border-border p-4">
					<p class="font-medium">
						{activeQuery
							? i18n.t('apps.templates.noMatchTitle', { query: activeQuery })
							: centerState !== 'all'
								? i18n.t('apps.templates.stateEmptyTitle')
								: i18n.t('apps.templates.emptyCategoryTitle')}
					</p>
					<p class="mt-1 text-sm text-muted-foreground">{i18n.t('apps.templates.noMatchBody')}</p>
					<div class="mt-3 flex flex-wrap gap-2">
						{#if activeQuery}
							<Button size="xs" onclick={clearSearch}>{i18n.t('apps.templates.searchClear')}</Button>
						{/if}
						{#if category !== 'all'}
							<Button size="xs" variant="outline" onclick={() => (category = 'all')}>
								{i18n.t('apps.templates.allCategories')}
							</Button>
						{/if}
						{#if centerState !== 'all'}
							<Button size="xs" variant="outline" onclick={() => (centerState = 'all')}>
								{i18n.t('apps.templates.stateAll')}
							</Button>
						{/if}
					</div>
				</div>
			{:else}
				{#each groups as group (group.category)}
					<section class="mb-4">
						<h4 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
							{categoryLabel(group.category)}
						</h4>
						<div class="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
							{#each group.templates as template (template.id)}
								{@const installed = installedByTemplate.get(template.id) ?? []}
								{@const updatable = updatableByTemplate.get(template.id) ?? []}
								<Card class="h-full {template.valid ? '' : 'border-destructive/50'}">
									<CardContent class="flex h-full flex-col pt-4">
										<div class="flex items-start justify-between gap-2">
											<span class="text-sm font-medium">{localized(template.name, i18n.locale) || template.id}</span>
											<Badge variant="secondary">{categoryLabel(template.category)}</Badge>
										</div>
										<p class="mt-1 text-xs text-muted-foreground">
											{localized(template.description, i18n.locale)}
										</p>
										<div class="mt-2 flex flex-wrap items-center gap-1.5">
											{#if installed.length > 0}
												<!-- Proven: a live app's persisted `template_id` is this
												     template's id. The link is read from the app record,
												     so it is still here after a reload. -->
												<Badge title={i18n.t('apps.templates.installedAppsTitle', { names: installed.join(', ') })}>
													{i18n.t('apps.templates.installedCount', { count: installed.length })}
												</Badge>
											{:else}
												<!-- Neutral state, not a guess: no live app carries this
												     template's id. That is honest for an app installed
												     before the engine recorded the link, for one installed
												     from a hand-written compose file, and for a template
												     that is simply not installed. -->
												<Badge
													variant="outline"
													class="text-muted-foreground"
													title={i18n.t('apps.templates.linkUnknownTitle')}
												>
													{i18n.t('apps.templates.linkUnknown')}
												</Badge>
											{/if}
											{#each template.hardware_accel ?? [] as accel (accel)}
												{#if hardwareAccelKey(accel)}
													<Badge variant="outline">{i18n.t(hardwareAccelKey(accel) ?? '')}</Badge>
												{/if}
											{/each}
											<span class="text-xs text-muted-foreground">
												{i18n.t('apps.templates.version', { version: template.version })}
											</span>
										</div>

										{#if !template.valid}
											<div class="mt-2 rounded-md border border-destructive/40 p-2">
												<p class="text-xs font-medium text-destructive-foreground">{i18n.t('apps.templates.broken')}</p>
												<p class="text-xs text-muted-foreground">{i18n.t('apps.templates.brokenBody')}</p>
												<ul class="mt-1 list-disc pl-4 text-xs text-destructive-foreground">
													{#each template.problems as problem, index (index)}
														<li>{problem}</li>
													{/each}
												</ul>
											</div>
										{/if}

										<!-- Update from template. This exists because the engine now
										     persists the parameters an install used: the update re-renders
										     THOSE, so the app's host ports and bind paths are reproduced
										     rather than reset to the template's defaults. It is offered
										     only for an app whose record proves that (id + parameters);
										     `updateUnavailable` explains every other installed app, so
										     the missing button is never a mystery. -->
										{#each updatable as preview (preview.app)}
											<div class="mt-2 border-t border-border pt-2">
												<p class="text-xs font-medium">
													{i18n.t('apps.templates.updateStoredParams')}
													<span class="font-mono">· {preview.app}</span>
												</p>
												{#if preview.params.length === 0}
													<p class="mt-1 text-xs text-muted-foreground">
														{i18n.t('apps.templates.updateNoParams')}
													</p>
												{:else}
													<ul class="mt-1 space-y-0.5 text-xs">
														{#each preview.params as row (row.id)}
															<li class={row.known ? 'text-muted-foreground' : 'text-destructive-foreground'}>
																<span class="font-medium">
																	{localized(row.label, i18n.locale) || row.id}
																</span>
																<span class="text-muted-foreground">=</span>
																<span class="font-mono">{row.value}</span>
																{#if !row.known}
																	<span>— {i18n.t('apps.templates.updateUnknownParam')}</span>
																{/if}
															</li>
														{/each}
													</ul>
												{/if}
												{#if preview.drift.kind === 'changed'}
													<p class="mt-1 text-xs font-medium">
														{i18n.t('apps.templates.updateVersionChanged', {
															current: preview.drift.current,
															stored: preview.drift.stored,
														})}
													</p>
												{:else if preview.drift.kind === 'unknown'}
													<p class="mt-1 text-xs text-muted-foreground">
														{i18n.t('apps.templates.updateVersionUnknown')}
													</p>
												{/if}
												{#if updateErrors[preview.app]}
													<!-- The engine is the authority on whether the stored map still
													     validates; its message names the parameter, so it is shown
													     verbatim rather than paraphrased. -->
													<p class="mt-1 text-xs text-destructive-foreground">
														{i18n.t('apps.templates.updateRefused', {
															error: updateErrors[preview.app],
														})}
													</p>
												{/if}
												<div class="mt-2 flex justify-end">
													<Button
														size="xs"
														variant="outline"
														disabled={disabled || updating === preview.app}
														onclick={() => onUpdate?.(preview.app)}
													>
														{updating === preview.app
															? i18n.t('apps.templates.updating')
															: i18n.t('apps.templates.update')}
													</Button>
												</div>
											</div>
										{/each}
										{#if onUpdate && installed.length > updatable.length && installed.length > 0}
											<p class="mt-2 text-xs text-muted-foreground">
												{i18n.t('apps.templates.updateUnavailable')}
											</p>
										{/if}

										<div class="mt-auto flex flex-wrap items-center justify-end gap-2 pt-3">
											{#if installed.length > 0 && onRevealApp}
												<!-- Works with the runtime down: finding the app's row is
												     a page action, not an engine one. -->
												<Button
													size="xs"
													variant="outline"
													title={i18n.t('apps.templates.installedAppsTitle', { names: installed.join(', ') })}
													onclick={() => onRevealApp(installed[0])}
												>{i18n.t('apps.templates.showInApps')}</Button>
											{/if}
											<Button
												size="xs"
												disabled={disabled || !template.valid}
												title={template.valid
													? disabled
														? i18n.t('apps.templates.runtimeDown')
														: undefined
													: i18n.t('apps.templates.brokenTitle')}
												onclick={() => onPick(template)}
											>{i18n.t(pickLabelKey)}</Button>
										</div>
									</CardContent>
								</Card>
							{/each}
						</div>
					</section>
				{/each}
			{/if}
		{/if}
</section>
