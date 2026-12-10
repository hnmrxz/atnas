<script lang="ts">
	/**
	 * The official-template gallery for /apps.
	 *
	 * Kept as a presentational component (props in, `onPick` out) for two
	 * reasons: the apps page cannot be server-rendered past its first "loading"
	 * paint, so the gallery's three states — populated, empty, one broken
	 * template — would otherwise be untestable; and the page already owns enough
	 * form state that inlining the gallery would bury it.
	 *
	 * Filtering, not hiding: `category` narrows the cards but never drops an
	 * invalid template. A broken template stays visible with its `problems`, so
	 * an operator can see that the library broke instead of the store silently
	 * shrinking (which is exactly what a store must never do).
	 */
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import {
		categoriesOf,
		filterTemplatesByCategory,
		groupTemplatesByCategory,
		hardwareAccelKey,
		humanizeCategory,
		knownCategoryKey,
		localized,
		type AppTemplate,
		type TemplateLibraryState,
		type TemplateLibraryUnavailableReason,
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
	}

	let { templates, library, reason, onPick, disabled = false }: Props = $props();

	let category = $state('all');

	const categories = $derived(categoriesOf(templates));
	const groups = $derived(
		groupTemplatesByCategory(filterTemplatesByCategory(templates, category), i18n.locale),
	);

	// A category that no longer exists (list refreshed, template library
	// changed under us) must not leave the gallery filtered to nothing.
	$effect(() => {
		if (category !== 'all' && !categories.includes(category)) category = 'all';
	});

	function categoryLabel(id: string): string {
		if (!id) return i18n.t('apps.templates.categoryOther');
		const key = knownCategoryKey(id);
		return key ? i18n.t(key) : humanizeCategory(id);
	}
</script>

<Card>
	<CardContent class="pt-6">
		<div class="mb-3">
			<h3 class="text-lg font-semibold">{i18n.t('apps.templates.title')}</h3>
			<p class="mt-1 text-sm text-muted-foreground">{i18n.t('apps.templates.subtitle')}</p>
		</div>

		{#if library === 'loading'}
			<p class="text-sm text-muted-foreground" aria-busy="true">{i18n.t('apps.templates.loading')}</p>
		{:else if library === 'unavailable'}
			<div class="rounded-md border border-border p-4">
				<p class="font-medium">{i18n.t('apps.templates.unavailableTitle')}</p>
				<p class="mt-1 text-sm text-muted-foreground">
					{reason === 'missing_method'
						? i18n.t('apps.templates.unavailableMethodBody')
						: i18n.t('apps.templates.unavailableBody')}
				</p>
			</div>
		{:else if templates.length === 0}
			<div class="rounded-md border border-border p-4">
				<p class="font-medium">{i18n.t('apps.templates.emptyTitle')}</p>
				<p class="mt-1 text-sm text-muted-foreground">{i18n.t('apps.templates.emptyBody')}</p>
			</div>
		{:else}
			{#if categories.length > 1}
				<div class="mb-4 flex flex-wrap gap-1.5" role="group" aria-label={i18n.t('apps.templates.filterLabel')}>
					<Button
						size="xs"
						variant={category === 'all' ? 'default' : 'outline'}
						aria-pressed={category === 'all'}
						onclick={() => (category = 'all')}
					>{i18n.t('apps.templates.allCategories')}</Button>
					{#each categories as id (id)}
						<Button
							size="xs"
							variant={category === id ? 'default' : 'outline'}
							aria-pressed={category === id}
							onclick={() => (category = id)}
						>{categoryLabel(id)}</Button>
					{/each}
				</div>
			{/if}

			{#each groups as group (group.category)}
				<section class="mb-4">
					<h4 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
						{categoryLabel(group.category)}
					</h4>
					<div class="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
						{#each group.templates as template (template.id)}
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
											<p class="text-xs font-medium text-destructive">{i18n.t('apps.templates.broken')}</p>
											<p class="text-xs text-muted-foreground">{i18n.t('apps.templates.brokenBody')}</p>
											<ul class="mt-1 list-disc pl-4 text-xs text-destructive">
												{#each template.problems as problem, index (index)}
													<li>{problem}</li>
												{/each}
											</ul>
										</div>
									{/if}

									<div class="mt-auto flex justify-end pt-3">
										<Button
											size="xs"
											disabled={disabled || !template.valid}
											title={template.valid
												? disabled
													? i18n.t('apps.templates.runtimeDown')
													: undefined
												: i18n.t('apps.templates.brokenTitle')}
											onclick={() => onPick(template)}
										>{i18n.t('apps.templates.create')}</Button>
									</div>
								</CardContent>
							</Card>
						{/each}
					</div>
				</section>
			{/each}
		{/if}
	</CardContent>
</Card>
