<script lang="ts">
	/**
	 * Needs attention — the dashboard's fixed "is anything wrong right now?"
	 * panel.
	 *
	 * ## Fixed element, not a widget
	 *
	 * It is deliberately outside `<div role="group" aria-label="…grid">`, like the
	 * first-run checklist and the sensors card above it, and for a stronger
	 * reason than those two: a widget can be hidden, reordered into a corner,
	 * given a quarter-column width or removed from a view — and then the one
	 * surface that answers "is anything wrong" would be missing from exactly the
	 * dashboard where the operator hid it. The question is machine-wide, so the
	 * panel is present on every view, in every density, at every width, and it
	 * never participates in drag/reorder or the per-view widget preferences.
	 * That also means `lib/dashboard.svelte.ts` (widget ids, presets, widths) is
	 * untouched — no new id, no preference version bump, nothing to migrate.
	 *
	 * ## What is tested where
	 *
	 * Every rule, threshold, severity and fold is decided in `$lib/attention.ts`
	 * and really tested there. This file is markup plus one severity→icon/label
	 * table; `attention-panel.test.ts` server-renders it in both locales, which
	 * proves the catalog binding, the severity-in-text requirement and the
	 * collapsed state, but not hover/focus — those need a browser.
	 */
	import { ArrowRight, CircleCheck, Info, OctagonAlert, TriangleAlert } from '@lucide/svelte';
	import { Badge, type BadgeVariant } from '$lib/components/ui/badge';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import {
		ATTENTION_ROUTE_LABEL_KEY,
		ATTENTION_SOURCE_LABEL_KEY,
		attentionHref,
		formatSourceList,
		type AttentionItem,
		type AttentionModel,
		type AttentionSeverity
	} from '$lib/attention';

	let { model }: { model: AttentionModel } = $props();

	// Bound translator: `i18n.t` reads `this.locale`, so handing the method
	// around unbound would lose the receiver.
	const t = (key: string, params?: Record<string, string | number>) => i18n.t(key, params);

	/**
	 * Severity → icon, word and colour token.
	 *
	 * The word is what carries the severity (a screen reader and a colour-blind
	 * operator both read it); the icon and the colours only reinforce it.
	 * `destructive` and `muted-foreground` are theme tokens. There is no
	 * `warning` token in the theme, so the warning icon uses the amber slot
	 * `chart-4`, which flips with the light/dark theme like every other token —
	 * a hard-coded `text-warning-foreground` would add to the design-system ratchet's
	 * palette debt and would not follow the theme.
	 */
	const SEVERITY: Record<
		AttentionSeverity,
		{ icon: typeof OctagonAlert; wordKey: string; badge: BadgeVariant; iconClass: string }
	> = {
		critical: {
			icon: OctagonAlert,
			wordKey: 'dashboard.attention.severity.critical',
			badge: 'destructive',
			iconClass: 'text-destructive-foreground'
		},
		warning: {
			icon: TriangleAlert,
			wordKey: 'dashboard.attention.severity.warning',
			badge: 'outline',
			iconClass: 'text-chart-4'
		},
		info: {
			icon: Info,
			wordKey: 'dashboard.attention.severity.info',
			badge: 'secondary',
			iconClass: 'text-muted-foreground'
		}
	};

	const counts = $derived(model.counts);
	const answered = $derived(formatSourceList(model.answered, t));
	const missing = $derived(formatSourceList(model.failed, t));

	/** The second line: our own copy, or the engine's sentence verbatim. */
	function detailOf(item: AttentionItem): string | null {
		if (item.detailKey) return t(item.detailKey, item.detailParams);
		return item.detailText;
	}

	function pageLabel(item: AttentionItem): string {
		return t(ATTENTION_ROUTE_LABEL_KEY[item.destination.route]);
	}

	function sourceLabel(item: AttentionItem): string {
		return t(ATTENTION_SOURCE_LABEL_KEY[item.source]);
	}
</script>

<Card
	class="mb-4 {counts.critical > 0 ? 'border-destructive/40 bg-destructive/5' : ''}"
	aria-labelledby="needs-attention-title"
>
	<CardContent class="py-4">
		<div class="flex flex-wrap items-start justify-between gap-3">
			<div class="min-w-0">
				<h2 id="needs-attention-title" class="flex items-center gap-2 text-base font-bold">
					{#if model.items.length > 0}
						<OctagonAlert
							class="h-4 w-4 shrink-0 {counts.critical > 0 ? 'text-destructive-foreground' : 'text-chart-4'}"
							aria-hidden="true"
						/>
					{:else}
						<CircleCheck class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
					{/if}
					{t('dashboard.attention.title')}
				</h2>
			</div>
			<!-- Live region: the only part that changes on its own between polls is
			     the numbers, so that is what a screen reader announces. The rows
			     below are ordinary content. -->
			<div class="flex flex-wrap items-center gap-2" aria-live="polite">
				{#if counts.critical > 0}
					<Badge variant="destructive">{t('dashboard.attention.countCritical', { count: counts.critical })}</Badge>
				{/if}
				{#if counts.warning > 0}
					<Badge variant="outline">{t('dashboard.attention.countWarning', { count: counts.warning })}</Badge>
				{/if}
				{#if counts.info > 0}
					<Badge variant="secondary">{t('dashboard.attention.countInfo', { count: counts.info })}</Badge>
				{/if}
			</div>
		</div>

		{#if model.allUnknown}
			<!-- Nothing has answered yet: saying "nothing needs attention" here would
			     be a claim the page cannot make. -->
			<p class="mt-3 flex items-center gap-2 text-sm text-muted-foreground" role="status">
				<TriangleAlert class="h-4 w-4 shrink-0" aria-hidden="true" />
				{t('dashboard.attention.checking')}
			</p>
		{:else if model.items.length === 0}
			<div class="mt-3">
				<p class="text-sm font-medium">
					{#if model.failed.length > 0}
						{t('dashboard.attention.partialCalm')}
					{:else}
						{t('dashboard.attention.calm')}
					{/if}
				</p>
				{#if model.answered.length > 0}
					<p class="mt-0.5 text-xs text-muted-foreground">
						{t('dashboard.attention.checked', { sources: answered })}
					</p>
				{/if}
				{#if model.failed.length > 0}
					<p class="mt-0.5 text-xs text-muted-foreground">
						{t('dashboard.attention.missing', { sources: missing })}
					</p>
				{/if}
			</div>
		{:else}
			<ul class="mt-3 list-none divide-y divide-border/60">
				{#each model.visible as item (item.id)}
					{@const style = SEVERITY[item.severity]}
					{@const ItemIcon = style.icon}
					{@const detail = detailOf(item)}
					<li>
						<!-- A real anchor: the row's purpose is to open the page that owns
						     the problem, and it must be middle-clickable and openable in a
						     new tab like any other link. -->
						<a
							href={attentionHref(item.destination)}
							class="flex items-start gap-3 rounded-md px-2 py-2 text-foreground no-underline transition-colors hover:bg-accent focus-visible:bg-accent"
						>
							<ItemIcon class="mt-0.5 h-4 w-4 shrink-0 {style.iconClass}" aria-hidden="true" />
							<span class="min-w-0 flex-1">
								<span class="flex flex-wrap items-center gap-2">
									<Badge variant={style.badge}>{t(style.wordKey)}</Badge>
									<span class="text-sm font-medium">{t(item.titleKey, item.titleParams)}</span>
								</span>
								{#if detail}
									<span class="mt-0.5 block break-words text-xs text-muted-foreground">{detail}</span>
								{/if}
								<span class="sr-only">{sourceLabel(item)}</span>
							</span>
							<span class="flex shrink-0 items-center gap-1 self-center text-xs text-primary">
								{pageLabel(item)}
								<ArrowRight class="h-3.5 w-3.5" aria-hidden="true" />
							</span>
						</a>
					</li>
				{/each}
			</ul>
			{#if model.hidden > 0}
				<p class="px-2 pt-1 text-xs text-muted-foreground">
					{t('dashboard.attention.more', { count: model.hidden })}
				</p>
			{/if}
			{#if model.failed.length > 0}
				<p class="px-2 pt-1 text-xs text-muted-foreground">
					{t('dashboard.attention.missing', { sources: missing })}
				</p>
			{/if}
		{/if}
	</CardContent>
</Card>
