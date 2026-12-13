<script lang="ts">
	/**
	 * Global task centre — the top-bar panel that aggregates everything running
	 * and everything that recently finished.
	 *
	 * ## Where the entry point lives, and why
	 *
	 * A trigger button in the top bar's right-hand cluster (between the command
	 * palette trigger and the Help menu), not an item in the account menu. The
	 * account menu is the one place a *notification* count would never be seen:
	 * it is closed by default, and its items are account actions, not "what is my
	 * machine doing". The button is icon-only, so it costs the same width as the
	 * existing Help/Power triggers, and the count rides inside it as a badge.
	 *
	 * It is NOT a `role="menu"`: the shell's three menus keep their own
	 * semantics (and `topbar-menu.test.ts` asserts there are exactly three), and
	 * this panel is a scannable list, not a set of commands. So it is a
	 * non-modal popover: `aria-haspopup="dialog"` on the trigger, `role="dialog"`
	 * on the panel, Escape closes it and restores focus, a press outside closes
	 * it, and Tab is never trapped.
	 *
	 * ## What is tested where
	 *
	 * All aggregation, ordering, folding and badge arithmetic live in
	 * `$lib/task-center.ts` and are really tested there. This file is markup plus
	 * focus/escape wiring; `TaskCenter.test.ts` server-renders it in both locales,
	 * which proves the catalog binding but not the pointer/focus behaviour — that
	 * needs a real browser.
	 */
	import { tick } from 'svelte';
	import { ListChecks, RefreshCw, X } from '@lucide/svelte';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { Card } from '$lib/components/ui/card';
	import ProgressBar from '$lib/components/ProgressBar.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { popSurface, pushSurface } from '$lib/dismiss-stack';
	import { Z } from '$lib/z';
	import {
		collapseRows,
		formatSourceList,
		formatTaskAge,
		outcomeBadgeVariant,
		outcomeLabelKey,
		TASK_CENTER_RECENT_LIMIT,
		TASK_CENTER_RUNNING_LIMIT,
		TASK_SOURCE_LABEL_KEY,
		type TaskCenterModel,
		type TaskRow
	} from '$lib/task-center';

	interface Props {
		/** Built by `buildTaskCenter` in the shell, from the sources it already fetches. */
		model: TaskCenterModel;
		/** Panel visibility; bindable so a test can render it open. */
		open?: boolean;
		/** A refresh is in flight — only affects the header's refresh button. */
		loading?: boolean;
		/** Refetch the sources. Called on open and from the refresh button. */
		onRefresh?: () => void;
	}

	let { model, open = $bindable(false), loading = false, onRefresh }: Props = $props();

	let wrapper = $state<HTMLDivElement | null>(null);
	let trigger = $state<HTMLButtonElement | null>(null);
	let panel = $state<HTMLDivElement | null>(null);

	// Bound translator: `i18n.t` reads `this.locale`, so handing the method
	// around unbound would lose the receiver.
	const t = (key: string, params?: Record<string, string | number>) => i18n.t(key, params);

	const running = $derived(collapseRows(model.running, TASK_CENTER_RUNNING_LIMIT));
	const recent = $derived(collapseRows(model.recent, TASK_CENTER_RECENT_LIMIT));

	/**
	 * The count, or `!` when there is nothing running but something recently
	 * failed. An error state with "0" in the badge would read as "nothing to
	 * see", which is the opposite of the intent.
	 */
	const badgeText = $derived(
		model.runningCount > 0 ? String(model.runningCount) : model.hasFailure ? '!' : ''
	);

	/** The trigger's accessible name carries both numbers, since the badge is decorative. */
	const triggerLabel = $derived(
		model.runningCount > 0 || model.failedCount > 0
			? t('taskCenter.triggerLabel', {
					running: model.runningCount,
					failed: model.failedCount
				})
			: t('taskCenter.trigger')
	);

	/** Sources that reported an error, as one sentence's worth of names. */
	const failedSources = $derived(formatSourceList(model.failed, t));

	function rowLabel(row: TaskRow): string {
		// An engine kind this build has no label for degrades to the wire value,
		// the same way `operationKindLabel` does on the Operations page.
		return row.labelKey ? t(row.labelKey) : row.engineKind;
	}

	/** Secondary line: what the row concerns, and the engine's own detail. */
	function rowSecondary(row: TaskRow): string {
		return [row.target, row.detail].filter((part): part is string => !!part).join(' · ');
	}

	function age(row: TaskRow): string {
		// Recomputed per render: the model is rebuilt on every poll, so the ages
		// stay current without a timer of their own.
		return formatTaskAge(row.timestamp, Math.floor(Date.now() / 1000), t);
	}

	/**
	 * True when this component is the one closing the panel (trigger toggle, X
	 * button, a row link, an outside press, focus leaving). Those paths decide
	 * where focus goes themselves. A close requested from outside — the shell's
	 * dismiss arbiter clears the bound `open` when Escape is pressed — is the
	 * only one that must put focus back on the trigger, which is exactly what
	 * the old Escape listener here used to do.
	 */
	let closedByComponent = false;
	/** Whether the panel has ever been open (the effect also runs on mount). */
	let wasOpen = false;

	function toggle(): void {
		const next = !open;
		if (!next) closedByComponent = true;
		open = next;
		// Opening is the one moment the panel must be current: a 20 s-old badge
		// number is fine, a 20 s-old row list behind a click is not.
		if (next) onRefresh?.();
	}

	function close(restoreFocus: boolean): void {
		closedByComponent = true;
		// Focus first, for the same reason the top-bar menus do: the panel is
		// about to unmount, and dropping focus to <body> loses the user's place.
		if (restoreFocus) trigger?.focus();
		open = false;
	}

	function onDocumentPointerDown(event: PointerEvent): void {
		if (!open) return;
		const target = event.target as Node | null;
		// A press inside the wrapper (trigger or panel) is handled by its own
		// click; closing here would make the following click re-open the panel.
		if (target && wrapper?.contains(target)) return;
		close(false);
	}

	function onWrapperFocusOut(event: FocusEvent): void {
		// Tab (or a press on a control outside) moved focus away: close, without
		// stealing focus back.
		const next = event.relatedTarget as Node | null;
		if (next && wrapper?.contains(next)) return;
		if (open) {
			closedByComponent = true;
			open = false;
		}
	}

	// The panel joins the dismiss stack only while it is open, so the shell's
	// single document-level Escape listener can close it as the topmost surface.
	// There is no keydown listener of our own any more: a document-level Escape
	// handler here was the fourth peer listener in the shell, and it could not be
	// ordered against the other three (see $lib/dismiss-stack.ts). The outside
	// press handler stays local — it is pointer geometry, not key arbitration.
	$effect(() => {
		if (open) {
			wasOpen = true;
			void tick().then(() => panel?.focus());
			pushSurface('task-center', { kind: 'task-center' });
			document.addEventListener('pointerdown', onDocumentPointerDown, true);
			return () => {
				popSurface('task-center');
				document.removeEventListener('pointerdown', onDocumentPointerDown, true);
			};
		}
		// Closed. Only an externally requested close owes focus back to the
		// trigger; the component's own paths already placed it where it belongs.
		if (wasOpen && !closedByComponent) trigger?.focus();
		wasOpen = false;
		closedByComponent = false;
	});
</script>

<div class="relative" bind:this={wrapper} onfocusout={onWrapperFocusOut}>
	<span class="relative inline-flex">
		<Button
			variant="ghost-border"
			size="icon-sm"
			bind:ref={trigger}
			aria-haspopup="dialog"
			aria-expanded={open}
			aria-controls="task-center-panel"
			aria-label={triggerLabel}
			title={triggerLabel}
			onclick={toggle}
		>
			<ListChecks size={15} />
		</Button>
		{#if badgeText}
			<!-- Decorative: the trigger's accessible name already states both
			     numbers, so a screen reader does not read the badge twice. -->
			<Badge
				variant={model.hasFailure ? 'destructive' : 'secondary'}
				aria-hidden="true"
				class="absolute -right-2 -top-2 px-1 py-0 text-xs"
			>
				{badgeText}
			</Badge>
		{/if}
	</span>

	{#if open}
		<div
			id="task-center-panel"
			role="dialog"
			aria-labelledby="task-center-title"
			tabindex="-1"
			bind:this={panel}
			class="fixed inset-x-2 top-16 {Z.popover} rounded-xl focus-visible:outline-none sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[22rem]"
		>
			<Card class="gap-0 py-0 shadow-lg">
				<div class="flex items-center gap-1 border-b border-border px-3 py-2">
					<h2 id="task-center-title" class="min-w-0 flex-1 truncate text-sm font-medium">
						{t('taskCenter.title')}
					</h2>
					{#if onRefresh}
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label={t('common.reload')}
							title={t('common.reload')}
							disabled={loading}
							onclick={() => onRefresh?.()}
						>
							<RefreshCw size={14} />
						</Button>
					{/if}
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={t('common.close')}
						title={t('common.close')}
						onclick={() => close(true)}
					>
						<X size={14} />
					</Button>
				</div>

				<div class="max-h-[70vh] overflow-y-auto px-2 py-2" aria-busy={loading}>
					{#if model.allFailed}
						<p class="px-1 py-2 text-xs text-muted-foreground" role="status">
							{t('taskCenter.allFailed')}
						</p>
					{:else if model.failed.length > 0}
						<p class="px-1 py-1 text-xs text-muted-foreground" role="status">
							{t('taskCenter.partial', { sources: failedSources })}
						</p>
					{/if}

					<section aria-labelledby="task-center-running-title" class="pb-1">
						<h3
							id="task-center-running-title"
							class="flex items-center gap-1.5 px-1 py-1 text-xs font-medium uppercase tracking-wide text-muted-foreground"
						>
							{t('taskCenter.running')}
							<Badge variant="secondary">{model.runningCount}</Badge>
						</h3>
						{#if running.visible.length === 0}
							<p class="px-1 py-1 text-xs text-muted-foreground">
								{t('taskCenter.runningEmpty')}
							</p>
						{:else}
							<ul class="space-y-0.5">
								{#each running.visible as row (row.id)}
									{@const secondary = rowSecondary(row)}
									<li>
										<!-- A real anchor: the row's whole purpose is to take you to
										     the page that owns the work, and it must be middle-clickable
										     and openable in a new tab like any other link. -->
										<a
											href={row.href}
											class="block rounded-md px-2 py-1.5 text-foreground no-underline transition-colors hover:bg-accent focus-visible:bg-accent"
											onclick={() => close(false)}
										>
											<span class="flex items-center gap-2">
												<span class="min-w-0 flex-1 truncate text-sm">{rowLabel(row)}</span>
												{#if row.filesystem}
													<span class="shrink-0 text-xs text-muted-foreground">
														{row.filesystem}
													</span>
												{/if}
												{#if row.percent != null}
													<span class="shrink-0 text-xs tabular-nums text-muted-foreground">
														{t('taskCenter.percent', { percent: row.percent })}
													</span>
												{/if}
											</span>
											{#if secondary}
												<span
													class="block truncate text-xs text-muted-foreground"
													title={secondary}>{secondary}</span
												>
											{/if}
											{#if row.percent != null}
												<span class="mt-1 block">
													<ProgressBar
														value={row.percent}
														label={t('taskCenter.progressLabel', {
															kind: rowLabel(row),
															target: row.target ?? row.filesystem ?? ''
														})}
														valueText={t('taskCenter.percent', { percent: row.percent })}
													/>
												</span>
											{/if}
											<span class="sr-only">
												{t('taskCenter.rowLink', { page: t(TASK_SOURCE_LABEL_KEY[row.source]) })}
											</span>
										</a>
									</li>
								{/each}
							</ul>
							{#if running.hidden > 0}
								<p class="px-2 py-1 text-xs text-muted-foreground">
									{t('taskCenter.moreRunning', { count: running.hidden })}
								</p>
							{/if}
						{/if}
					</section>

					<section aria-labelledby="task-center-recent-title" class="border-t border-border pt-1">
						<h3
							id="task-center-recent-title"
							class="flex items-center gap-1.5 px-1 py-1 text-xs font-medium uppercase tracking-wide text-muted-foreground"
						>
							{t('taskCenter.recent')}
							{#if model.failedCount > 0}
								<Badge variant="destructive">{model.failedCount}</Badge>
							{/if}
						</h3>
						{#if recent.visible.length === 0}
							<p class="px-1 py-1 text-xs text-muted-foreground">{t('taskCenter.recentEmpty')}</p>
						{:else}
							<ul class="space-y-0.5">
								{#each recent.visible as row (row.id)}
									{@const secondary = rowSecondary(row)}
									{@const rowAge = age(row)}
									<li>
										<a
											href={row.href}
											class="block rounded-md px-2 py-1.5 text-foreground no-underline transition-colors hover:bg-accent focus-visible:bg-accent"
											onclick={() => close(false)}
										>
											<span class="flex items-center gap-2">
												<span class="min-w-0 flex-1 truncate text-sm">{rowLabel(row)}</span>
												{#if row.filesystem}
													<span class="shrink-0 text-xs text-muted-foreground">
														{row.filesystem}
													</span>
												{/if}
												{#if row.outcome}
													<Badge variant={outcomeBadgeVariant(row.outcome)}>
														{t(outcomeLabelKey(row.outcome))}
													</Badge>
												{/if}
												{#if rowAge}
													<span class="shrink-0 text-xs tabular-nums text-muted-foreground">
														{rowAge}
													</span>
												{/if}
											</span>
											{#if secondary}
												<span
													class="block truncate text-xs {row.outcome === 'failed'
														? 'text-destructive-foreground'
														: 'text-muted-foreground'}"
													title={secondary}>{secondary}</span
												>
											{/if}
											<span class="sr-only">
												{t('taskCenter.rowLink', { page: t(TASK_SOURCE_LABEL_KEY[row.source]) })}
											</span>
										</a>
									</li>
								{/each}
							</ul>
							{#if recent.hidden > 0}
								<p class="px-2 py-1 text-xs text-muted-foreground">
									{t('taskCenter.moreRecent', { count: recent.hidden })}
								</p>
							{/if}
						{/if}
					</section>
				</div>
			</Card>
		</div>
	{/if}
</div>
