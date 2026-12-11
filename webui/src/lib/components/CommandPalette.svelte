<script lang="ts">
	/**
	 * Command palette — the keyboard shortcut layer's front door, and the
	 * system-wide "where is X?" box.
	 *
	 * ## ARIA pattern: dialog + combobox/listbox with `aria-activedescendant`
	 *
	 * The overlay is a `role="dialog"` with `aria-modal="true"`, named by a
	 * visually-hidden heading. Inside it, the search field is the ARIA 1.2
	 * *combobox* (`role="combobox"`, `aria-expanded`, `aria-controls`) and the
	 * result list is the `role="listbox"` it controls. Which row is active is
	 * expressed by `aria-activedescendant` on the input, not by moving DOM
	 * focus into the list.
	 *
	 * Why that pattern and not a focusable list:
	 *
	 * - The palette's whole interaction is typing. If arrow keys moved real DOM
	 *   focus into the list, every keystroke would need a separate "put me back
	 *   in the input" step, and typing a letter after arrowing down would do
	 *   nothing (or worse, jump the list by first-letter search). Keeping focus
	 *   in the input makes "type, arrow, type, Enter" one continuous flow.
	 * - It is the pattern assistive technology already knows for
	 *   "input plus filtered suggestions" (the same one VS Code, GitHub and the
	 *   APG combobox example use), and `aria-activedescendant` announcements are
	 *   what screen readers expect to follow the highlighted row.
	 * - One focus stop also means the focus-restore contract is simple: the
	 *   palette focuses exactly one element on open and returns focus to exactly
	 *   the element it took it from on close.
	 *
	 * The shortcut list (`?` / Ctrl+/) is a view *inside* the same dialog, but
	 * it is not a listbox: there is nothing to select, so it renders as a
	 * definition list next to a plain filter field. Claiming combobox semantics
	 * for a list you cannot choose from would be a lie to a screen reader.
	 *
	 * ## One navigable order with grouped results
	 *
	 * When the query is non-empty the list also carries engine results — files,
	 * file *content*, apps and app templates — grouped under section headings. A
	 * listbox that
	 * contains "headings you cannot select" is exactly where such lists usually
	 * break: the hidden assumption is that option *n* is child *n*. Here the
	 * flattening happens once, in `$lib/universal-search.ts#buildPaletteView`:
	 * it returns `rows` (everything, in render order, including section and
	 * status lines) and `selectable` (the same entries renumbered 0..n-1). The
	 * template renders `rows`, marks a row as an option only when it is in
	 * `selectable`, and every keyboard calculation uses `selectable.length`.
	 * Headings are therefore skipped by ArrowUp/ArrowDown/Home/End because they
	 * are simply not in that list, and `aria-activedescendant` always names a
	 * real option.
	 *
	 * ## Where the results come from
	 *
	 * Pages are filtered locally and instantly (`filterPaletteItems`), exactly as
	 * before: the palette already holds the viewer's *permission-filtered*
	 * navigation, so it can never offer a page the viewer cannot open. Files,
	 * content matches, apps and templates come from one debounced
	 * `search.universal` RPC — see `$lib/universal-search.ts` for the sequence
	 * rule that discards a stale answer, for the query that builds every
	 * destination, and for the pure splitter that turns a content excerpt into
	 * plain/matching runs (the engine sends text, never HTML).
	 *
	 * An engine without `search.universal` (an older appliance) answers with
	 * JSON-RPC `MethodNotFound`. That is recognised, and the palette behaves
	 * exactly as it did before this feature: page results only, the same
	 * "no pages match" message, no extra sections. Any other failure keeps the
	 * page results working and adds one line saying the cross-system search is
	 * unavailable — never an empty dialog, never an error state.
	 *
	 * ## Keys it claims
	 *
	 * Ctrl/Cmd+K (toggle, works even while typing), `/` (open, not while typing),
	 * `?` or Ctrl+/ (shortcut list), plus ArrowUp/ArrowDown/Home/End/Enter while
	 * open. Escape (close) is registered here but arbitrated by the shell: only
	 * this component's `open` effect decides that the palette is the topmost
	 * dismissable surface, and the shell's one document-level Escape listener
	 * clears it (see $lib/dismiss-stack.ts). Nothing else is intercepted —
	 * see `paletteIntent` in `$lib/command-palette.ts`.
	 *
	 * No destructive action has a shortcut: every binding here either opens this
	 * dialog or moves the highlight inside it. The only "act" key is Enter, and
	 * it navigates to a real route.
	 */
	import { onMount, tick, untrack } from 'svelte';
	import { Keyboard, Search } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { getClient } from '$lib/client';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { isMenuNavKey } from '$lib/menu-nav';
	import {
		PALETTE_SHORTCUTS,
		filterPaletteItems,
		isEditableTarget,
		nextPaletteIndex,
		paletteIntent,
		paletteItems,
		type EditableTargetLike
	} from '$lib/command-palette';
	import {
		UNIVERSAL_SEARCH_DEBOUNCE_MS,
		UNIVERSAL_SEARCH_LIMIT,
		applyUniversalOutcome,
		beginUniversalSearch,
		buildPaletteView,
		idleSearch,
		normaliseUniversalResponse,
		type PaletteEntryRow,
		type UniversalOutcome,
		type UniversalSearchResponse,
		type UniversalSearchState
	} from '$lib/universal-search';
	import type { NavEntry } from '$lib/navigation';
	import { popSurface, pushSurface } from '$lib/dismiss-stack';
	import { Z } from '$lib/z';

	interface Props {
		/** Already permission-filtered navigation (`resolveNavigation` output). */
		entries: NavEntry[];
		/** Palette visibility; bindable so the shell's trigger button can open it. */
		open?: boolean;
		/** Called with the chosen href. The shell routes it. */
		onNavigate?: (href: string) => void;
		/**
		 * The `search.universal` call, returning the raw RPC result.
		 *
		 * Injected so a test (or a future host surface) can supply its own; the
		 * default is the real engine call on the shared client.
		 */
		search?: (query: string) => Promise<unknown>;
		/**
		 * Seeds the first open, so the SSR render tests can prove the grouped
		 * view, and a deep link (`?q=`) could reuse it later. Production leaves
		 * both unset: a real open starts with an empty query.
		 */
		initialQuery?: string;
		initialResult?: UniversalSearchResponse | null;
	}

	let {
		entries,
		open = $bindable(false),
		onNavigate,
		search,
		initialQuery = '',
		initialResult = null
	}: Props = $props();

	type Mode = 'pages' | 'shortcuts';

	/**
	 * The seed is deliberately read once: it describes the *first* open, not a
	 * binding that mirrors the parent. `untrack` says so to the compiler, which
	 * would otherwise warn that a prop was captured by an initializer.
	 */
	const seed = untrack(() => ({ query: initialQuery.trim(), result: initialResult }));

	let mode = $state<Mode>('pages');
	let query = $state(seed.query);
	let active = $state(0);
	let dialog = $state<HTMLDivElement | null>(null);
	let searchInput = $state<HTMLInputElement | null>(null);
	let restoreFocus: HTMLElement | null = null;
	/** Non-reactive: which view the pending open should show (see the effect). */
	let pendingMode: Mode | null = null;

	/**
	 * Universal-search state. Seeded on the server (SSR tests) from the props;
	 * `resetView` re-seeds it on the client and then asks the engine again.
	 */
	let searchState = $state<UniversalSearchState>(
		seed.result
			? { status: 'ready', query: seed.query, seq: 0, response: seed.result, missing: false }
			: idleSearch()
	);
	/**
	 * Sequence of the newest request. Plain `let`, not `$state`: it is compared
	 * inside callbacks and must never make the view re-render by itself. Bumped
	 * on every keystroke, so a slower answer to an older query is discarded.
	 */
	let searchSeq = 0;
	let searchTimer: ReturnType<typeof setTimeout> | null = null;

	const items = $derived(paletteItems(entries));
	const pages = $derived(filterPaletteItems(items, query));
	const view = $derived(
		buildPaletteView({
			pages,
			state: searchState,
			query,
			locale: i18n.locale,
			translate: (key, params) => i18n.t(key, params)
		})
	);
	/** Clamped so a shrinking result set can never point past the end. */
	const activeIndex = $derived(Math.min(active, Math.max(view.selectable.length - 1, 0)));
	const activeId = $derived(
		mode === 'pages' && view.selectable.length > 0 ? optionId(view.selectable[activeIndex].id) : undefined
	);
	const title = $derived(
		mode === 'pages' ? i18n.t('palette.title') : i18n.t('palette.titleShortcuts')
	);
	/** "Pages" while the palette is a page list; "Search results" once grouped. */
	const listLabel = $derived(
		view.rows.some((row) => row.kind === 'section')
			? i18n.t('palette.universal.listLabel')
			: i18n.t('palette.listLabel')
	);

	/** Rows of the shortcut list, defined next to the key logic so the list and
	 *  the behaviour it documents cannot drift apart. */
	const SHORTCUTS = PALETTE_SHORTCUTS;

	function optionId(id: string): string {
		return `command-palette-option-${id}`;
	}

	function activeElement(): HTMLElement | null {
		return typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null);
	}

	/** Drop the pending debounce and invalidate any in-flight answer. */
	function cancelSearch(): void {
		if (searchTimer !== null) {
			clearTimeout(searchTimer);
			searchTimer = null;
		}
		searchSeq += 1;
	}

	async function callUniversalSearch(trimmed: string): Promise<UniversalOutcome> {
		try {
			const raw = search
				? await search(trimmed)
				: await getClient().call('search.universal', {
						query: trimmed,
						limit: UNIVERSAL_SEARCH_LIMIT
					});
			const response = normaliseUniversalResponse(raw);
			// A payload that is not the documented shape is treated like a failed
			// call: the page results still work, the extra sections do not appear.
			if (!response) return { ok: false, error: { message: 'unexpected search payload' } };
			return { ok: true, response };
		} catch (error) {
			return { ok: false, error };
		}
	}

	async function runSearch(seq: number, trimmed: string): Promise<void> {
		const outcome = await callUniversalSearch(trimmed);
		// `searchSeq` is the newest request; anything else is a stale answer for a
		// query the operator has already moved on from.
		searchState = applyUniversalOutcome(searchState, searchSeq, seq, outcome);
	}

	/**
	 * Start (or restart) the debounced engine search for `raw`.
	 *
	 * Takes the query as a parameter on purpose: reading the reactive `query`
	 * here would make the open effect depend on it, and the effect itself writes
	 * `query` — an effect that re-runs on its own write is a loop.
	 */
	function queueSearch(raw: string): void {
		const trimmed = raw.trim();
		cancelSearch();
		if (trimmed === '') {
			searchState = idleSearch();
			return;
		}
		const seq = searchSeq;
		searchState = beginUniversalSearch(seq, trimmed);
		searchTimer = setTimeout(() => {
			searchTimer = null;
			void runSearch(seq, trimmed);
		}, UNIVERSAL_SEARCH_DEBOUNCE_MS);
	}

	function resetView(next: Mode): void {
		mode = next;
		const seeded = next === 'pages' ? seed.query : '';
		query = seeded;
		active = 0;
		cancelSearch();
		searchState =
			next === 'pages' && seed.result
				? { status: 'ready', query: seeded, seq: searchSeq, response: seed.result, missing: false }
				: idleSearch();
		if (seeded !== '') queueSearch(seeded);
		void tick().then(() => searchInput?.focus());
	}

	async function openPalette(next: Mode): Promise<void> {
		// Snapshot the trigger *before* the dialog renders: document.activeElement
		// moves to the palette's input on the next tick and the original target
		// would be gone.
		restoreFocus ??= activeElement();
		pendingMode = next;
		open = true;
		await tick();
	}

	function closePalette(): void {
		cancelSearch();
		open = false;
		restoreFocusToTrigger();
	}

	/**
	 * Put focus back where the palette took it from, once.
	 *
	 * `restoreFocus` is cleared first so the close effect cannot repeat it: a
	 * close that ran `closePalette()` already restored focus before the dialog
	 * unmounted, and the effect below then sees nothing to do.
	 */
	function restoreFocusToTrigger(): void {
		const target = restoreFocus;
		restoreFocus = null;
		// Focusing before the dialog unmounts is fine: the trigger is not inside
		// it. A node that a route change already removed is skipped, so a
		// keyboard user who navigated is not thrown to <body>.
		if (target && typeof target.focus === 'function' && target.isConnected !== false) {
			target.focus();
		}
	}

	// Register with the dismiss stack while open, so the shell's single Escape
	// listener can see that the palette is the topmost surface. `pushSurface` is
	// positional on purpose: a re-run while already open must not lift the palette
	// above a surface opened after it (see $lib/dismiss-stack.ts).
	$effect(() => {
		if (!open) return;
		pushSurface('command-palette', { kind: 'palette' });
		return () => {
			popSurface('command-palette');
		};
	});

	// `open` is the state that matters (the shell's trigger button and the dismiss
	// arbiter set it through the binding, the keyboard path goes through
	// openPalette), so all per-open setup lives here. It reads `open` and nothing
	// else reactive, so it cannot loop on the state it writes.
	$effect(() => {
		if (!open) {
			// The bound `open` can be cleared from outside the component — that is
			// how the shell's Escape arbiter closes the palette — and that path
			// never runs closePalette(). The focus contract still applies, so
			// restore it here for every close that did not already do so.
			restoreFocusToTrigger();
			return;
		}
		restoreFocus ??= activeElement();
		resetView(pendingMode ?? 'pages');
		pendingMode = null;
	});

	function activate(index: number): void {
		const row: PaletteEntryRow | undefined = view.selectable[index];
		if (!row) return;
		closePalette();
		if (onNavigate) onNavigate(row.href);
		else if (typeof window !== 'undefined') window.location.assign(row.href);
	}

	function onDocumentKeydown(event: KeyboardEvent): void {
		const intent = paletteIntent({
			key: event.key,
			ctrlKey: event.ctrlKey,
			metaKey: event.metaKey,
			altKey: event.altKey,
			shiftKey: event.shiftKey,
			isComposing: event.isComposing,
			typingInField: isEditableTarget(event.target as EditableTargetLike | null),
			open
		});
		if (!intent) return;
		// Escape is not the palette's to consume any more. The shell installs ONE
		// document-level capture listener that asks `$lib/dismiss-stack` who owns
		// the key and closes only that surface; if the palette also closed here,
		// one press would close the palette *and* whatever is beneath it.
		if (intent === 'close') return;

		event.preventDefault();
		// Document level, capture phase: the key is claimed before any
		// element-level handler can act on it, and `stopPropagation` keeps the
		// rest of the tree from also reacting to a key the palette consumed.
		event.stopPropagation();

		if (intent === 'toggle') {
			if (open) closePalette();
			else void openPalette('pages');
		} else if (intent === 'open') void openPalette('pages');
		else void openPalette('shortcuts');
	}

	function focusableNodes(): HTMLElement[] {
		if (!dialog) return [];
		return Array.from(
			dialog.querySelectorAll<HTMLElement>('input, button, a[href], [tabindex]:not([tabindex="-1"])')
		).filter((node) => !node.hasAttribute('disabled') && node.getAttribute('aria-hidden') !== 'true');
	}

	/**
	 * `aria-modal="true"` promises the rest of the page is unavailable, so the
	 * dialog must not leak Tab into it. Nothing here decides *which row is
	 * selected* (that is `nextPaletteIndex`, unit-tested); this is only the
	 * focus boundary, which cannot exist without a DOM.
	 */
	function trapTab(event: KeyboardEvent): void {
		const nodes = focusableNodes();
		if (nodes.length === 0) {
			event.preventDefault();
			return;
		}
		const first = nodes[0];
		const last = nodes[nodes.length - 1];
		const current = activeElement();
		const inside = !!current && !!dialog?.contains(current);
		if (event.shiftKey) {
			if (!inside || current === first) {
				event.preventDefault();
				last.focus();
			}
		} else if (!inside || current === last) {
			event.preventDefault();
			first.focus();
		}
	}

	function onDialogKeydown(event: KeyboardEvent): void {
		if (event.key === 'Tab') {
			trapTab(event);
			return;
		}
		if (mode !== 'pages') return;
		// Only the search field speaks combobox: Enter on a footer button must
		// keep its native meaning.
		if (event.target !== searchInput) return;
		if (event.key === 'Enter') {
			event.preventDefault();
			activate(activeIndex);
			return;
		}
		if (!isMenuNavKey(event.key)) return;
		event.preventDefault();
		active = nextPaletteIndex(activeIndex, view.selectable.length, event.key);
	}

	function onSurfaceClick(event: MouseEvent): void {
		if (event.target === event.currentTarget) closePalette();
	}

	onMount(() => {
		document.addEventListener('keydown', onDocumentKeydown, true);
		return () => {
			document.removeEventListener('keydown', onDocumentKeydown, true);
			cancelSearch();
		};
	});
</script>

{#if open}
	<!--
		The click-to-dismiss surface carries role="presentation" (it is not a
		control, it is the modal backdrop) and is also where the dialog's keydown
		bubbles to. Escape is arbitrated by the shell's dismiss stack, so it works
		from anywhere; Tab/arrows are handled by the surface.
	-->
	<div
		class="fixed inset-0 {Z.palette} flex items-start justify-center bg-background/60 px-4 pt-[10vh] backdrop-blur-[2px]"
		role="presentation"
		onclick={onSurfaceClick}
		onkeydown={onDialogKeydown}
	>
		<div
			bind:this={dialog}
			role="dialog"
			aria-modal="true"
			aria-labelledby="command-palette-title"
			class="relative w-full max-w-[560px] overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-2xl"
		>
			<h2 id="command-palette-title" class="sr-only">{title}</h2>

			<div class="flex items-center gap-2 border-b border-border px-3">
				<Search size={15} class="shrink-0 text-muted-foreground/60" aria-hidden="true" />
				<Input
					bind:ref={searchInput}
					type="text"
					role={mode === 'pages' ? 'combobox' : undefined}
					aria-expanded={mode === 'pages' ? true : undefined}
					aria-controls={mode === 'pages' ? 'command-palette-listbox' : undefined}
					aria-autocomplete={mode === 'pages' ? 'list' : undefined}
					aria-activedescendant={activeId}
					aria-label={mode === 'pages'
						? i18n.t('palette.searchLabel')
						: i18n.t('palette.filterShortcuts')}
					placeholder={mode === 'pages'
						? i18n.t('palette.searchPlaceholder')
						: i18n.t('palette.filterPlaceholder')}
					autocomplete="off"
					autocapitalize="off"
					spellcheck={false}
					value={query}
					oninput={(event) => {
						const value = event.currentTarget.value;
						query = value;
						active = 0;
						queueSearch(value);
					}}
					class="h-11 w-full border-0 bg-transparent px-0 shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
				/>
				<kbd class="hidden shrink-0 rounded border border-border px-1.5 py-0.5 font-mono text-xs text-muted-foreground/60 sm:block">Esc</kbd>
			</div>

			{#if mode === 'pages'}
				<ul
					id="command-palette-listbox"
					role="listbox"
					aria-label={listLabel}
					class="max-h-[min(60vh,340px)] overflow-y-auto p-1"
				>
					{#each view.rows as row (row.key)}
						{#if row.kind === 'section'}
							<!--
								A section heading, not an option: `buildPaletteView` keeps
								it out of the selectable list, so the arrow keys step over
								it and `aria-activedescendant` never names it. role
								="presentation" keeps listbox semantics from claiming a
								choice that does not exist.
							-->
							<li
								role="presentation"
								class="px-2.5 pb-1 pt-2 text-xs font-medium text-muted-foreground"
							>
								{row.text}
							</li>
						{:else if row.kind === 'note'}
							<!-- Loading / empty / truncated / unavailable line. Not selectable. -->
							<li role="presentation" class="px-2.5 py-2 text-sm text-muted-foreground">
								{row.text}
							</li>
						{:else}
							<!--
								`aria-activedescendant` (above) is what makes a row "active",
								so rows are not focusable and real focus never lands here.
								The keydown handler is what the row would need if it ever did
								(e.g. a browser that focuses a clicked list item): Enter and
								Space activate the same row the click does, instead of letting
								an interactive-looking row be pointer-only.
							-->
							<li
								id={optionId(row.id)}
								role="option"
								aria-selected={row.optionIndex === activeIndex}
								class="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-sm {row.optionIndex === activeIndex
									? 'bg-accent text-accent-foreground'
									: 'text-foreground'}"
								onclick={() => activate(row.optionIndex)}
								onkeydown={(event) => {
									if (event.key === 'Enter' || event.key === ' ') {
										event.preventDefault();
										activate(row.optionIndex);
									}
								}}
							>
								<span class="min-w-0 flex-1 truncate">{row.title}</span>
								{#if row.segments}
									<!--
										A content hit's excerpt, split into plain/matching runs by
										`highlightSegments` (pure, unit-tested). Every run is rendered
										as TEXT: Svelte escapes `segment.text`, so file content can
										never become markup, and the engine never had to send HTML.
										The `{#each}` is on one line on purpose: whitespace between
										the branches would land inside the excerpt.
									-->
									<span class="min-w-0 max-w-[55%] truncate text-xs text-muted-foreground/80">{#each row.segments as segment, segmentIndex (segmentIndex)}{#if segment.match}<mark class="rounded-sm bg-primary/15 px-0.5 font-medium text-foreground">{segment.text}</mark>{:else}{segment.text}{/if}{/each}</span>
								{:else if row.detail}
									<span class="min-w-0 max-w-[45%] truncate text-xs text-muted-foreground/80">{row.detail}</span>
								{/if}
								{#if row.lineText}
									<span class="shrink-0 text-xs text-muted-foreground">{row.lineText}</span>
								{:else if row.hint}
									<span class="shrink-0 text-xs text-muted-foreground">{row.hint}</span>
								{/if}
							</li>
						{/if}
					{/each}
				</ul>
				{#if view.emptyText}
					<p class="px-4 py-6 text-center text-sm text-muted-foreground" role="status">
						{view.emptyText}
					</p>
				{/if}
			{:else}
				<dl class="max-h-[min(60vh,340px)] overflow-y-auto px-3 py-2 text-sm">
					{#each SHORTCUTS as row (row.labelKey)}
						<div class="flex items-center justify-between gap-3 py-1.5">
							<dt class="text-foreground">{i18n.t(row.labelKey)}</dt>
							<dd class="flex shrink-0 items-center gap-1.5">
								{#each row.chords as chord, chordIndex}
									{#if chordIndex > 0}
										<span class="text-xs text-muted-foreground/60">/</span>
									{/if}
									<span class="flex items-center gap-1">
										{#each chord as key, keyIndex}
											{#if keyIndex > 0}
												<span class="text-muted-foreground/40" aria-hidden="true">+</span>
											{/if}
											<kbd class="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">{key}</kbd>
										{/each}
									</span>
								{/each}
							</dd>
						</div>
					{/each}
				</dl>
			{/if}

			<div class="flex items-center justify-between gap-2 border-t border-border px-3 py-1.5">
				<span class="hidden truncate text-xs text-muted-foreground sm:block">{i18n.t('palette.footerHint')}</span>
				<div class="ml-auto flex shrink-0 items-center gap-1">
					{#if mode === 'pages'}
						<Button
							variant="ghost"
							size="xs"
							aria-keyshortcuts="?"
							onclick={() => resetView('shortcuts')}
						>
							<Keyboard size={12} />
							{i18n.t('palette.openShortcuts')}
						</Button>
					{:else}
						<Button variant="ghost" size="xs" onclick={() => resetView('pages')}>
							{i18n.t('palette.backToPages')}
						</Button>
					{/if}
					<Button variant="ghost" size="xs" onclick={closePalette}>
						{i18n.t('common.close')}
					</Button>
				</div>
			</div>
		</div>
	</div>
{/if}
