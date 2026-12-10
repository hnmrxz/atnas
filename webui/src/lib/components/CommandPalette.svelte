<script lang="ts">
	/**
	 * Command palette — the keyboard shortcut layer's front door.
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
	 * ## Keys it claims
	 *
	 * Ctrl/Cmd+K (toggle, works even while typing), `/` (open, not while
	 * typing), `?` or Ctrl+/ (shortcut list), Escape (close), plus
	 * ArrowUp/ArrowDown/Home/End/Enter while open. Nothing else is intercepted —
	 * see `paletteIntent` in `$lib/command-palette.ts`.
	 *
	 * No destructive action has a shortcut: every binding here either opens this
	 * dialog or moves the highlight inside it. The only "act" key is Enter, and
	 * it navigates to a page.
	 */
	import { onMount, tick } from 'svelte';
	import { Keyboard, Search } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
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
	import type { NavEntry } from '$lib/navigation';

	interface Props {
		/** Already permission-filtered navigation (`resolveNavigation` output). */
		entries: NavEntry[];
		/** Palette visibility; bindable so the shell's trigger button can open it. */
		open?: boolean;
		/** Called with the chosen href. The shell routes it. */
		onNavigate?: (href: string) => void;
	}

	let { entries, open = $bindable(false), onNavigate }: Props = $props();

	type Mode = 'pages' | 'shortcuts';

	let mode = $state<Mode>('pages');
	let query = $state('');
	let active = $state(0);
	let dialog = $state<HTMLDivElement | null>(null);
	let searchInput = $state<HTMLInputElement | null>(null);
	let restoreFocus: HTMLElement | null = null;
	/** Non-reactive: which view the pending open should show (see the effect). */
	let pendingMode: Mode | null = null;

	const items = $derived(paletteItems(entries));
	const matches = $derived(filterPaletteItems(items, query));
	/** Clamped so a shrinking result set can never point past the end. */
	const activeIndex = $derived(Math.min(active, Math.max(matches.length - 1, 0)));
	const activeId = $derived(
		mode === 'pages' && matches.length > 0 ? optionId(matches[activeIndex].id) : undefined
	);
	const title = $derived(
		mode === 'pages' ? i18n.t('palette.title') : i18n.t('palette.titleShortcuts')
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

	function resetView(next: Mode): void {
		mode = next;
		query = '';
		active = 0;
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
		open = false;
		const target = restoreFocus;
		restoreFocus = null;
		// Focusing before the dialog unmounts is fine: the trigger is not inside
		// it. A node that a route change already removed is skipped, so a
		// keyboard user who navigated is not thrown to <body>.
		if (target && typeof target.focus === 'function' && target.isConnected !== false) {
			target.focus();
		}
	}

	// `open` is the state that matters (the shell's trigger button sets it through
	// the binding, the keyboard path goes through openPalette), so all per-open
	// setup lives here. It reads `open` and nothing else reactive, so it cannot
	// loop on the state it writes.
	$effect(() => {
		if (!open) return;
		restoreFocus ??= activeElement();
		resetView(pendingMode ?? 'pages');
		pendingMode = null;
	});

	function activate(index: number): void {
		const item = matches[index];
		if (!item) return;
		closePalette();
		if (onNavigate) onNavigate(item.href);
		else if (typeof window !== 'undefined') window.location.assign(item.href);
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

		event.preventDefault();
		// Document level, capture phase: the key is claimed before any
		// element-level handler can act on it, and `stopPropagation` keeps the
		// rest of the tree from also reacting to a key the palette consumed. The
		// shell's own document-level Escape handler ignores Escape while the
		// palette is open (see `paletteOpen` in +layout.svelte), so exactly one
		// surface closes per press.
		event.stopPropagation();

		if (intent === 'close') closePalette();
		else if (intent === 'toggle') {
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
		active = nextPaletteIndex(activeIndex, matches.length, event.key);
	}

	function onSurfaceClick(event: MouseEvent): void {
		if (event.target === event.currentTarget) closePalette();
	}

	onMount(() => {
		document.addEventListener('keydown', onDocumentKeydown, true);
		return () => document.removeEventListener('keydown', onDocumentKeydown, true);
	});
</script>

{#if open}
	<!--
		The click-to-dismiss surface carries role="presentation" (it is not a
		control, it is the modal backdrop) and is also where the dialog's keydown
		bubbles to. Escape is handled document-wide above, so it works from
		anywhere; Tab/arrows are handled by the surface.
	-->
	<div
		class="fixed inset-0 z-[60] flex items-start justify-center bg-background/60 px-4 pt-[10vh] backdrop-blur-[2px]"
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
						query = event.currentTarget.value;
						active = 0;
					}}
					class="h-11 w-full border-0 bg-transparent px-0 shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
				/>
				<kbd class="hidden shrink-0 rounded border border-border px-1.5 py-0.5 font-mono text-xs text-muted-foreground/60 sm:block">Esc</kbd>
			</div>

			{#if mode === 'pages'}
				<ul
					id="command-palette-listbox"
					role="listbox"
					aria-label={i18n.t('palette.listLabel')}
					class="max-h-[min(60vh,340px)] overflow-y-auto p-1"
				>
					{#each matches as item, index (item.id)}
						<!--
							`aria-activedescendant` (above) is what makes a row "active",
							so rows are not focusable and real focus never lands here.
							The keydown handler is what the row would need if it ever did
							(e.g. a browser that focuses a clicked list item): Enter and
							Space activate the same row the click does, instead of letting
							an interactive-looking row be pointer-only.
						-->
						<li
							id={optionId(item.id)}
							role="option"
							aria-selected={index === activeIndex}
							class="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-sm {index === activeIndex
								? 'bg-accent text-accent-foreground'
								: 'text-foreground'}"
							onclick={() => activate(index)}
							onkeydown={(event) => {
								if (event.key === 'Enter' || event.key === ' ') {
									event.preventDefault();
									activate(index);
								}
							}}
						>
							<span class="min-w-0 flex-1 truncate">{item.label}</span>
							{#if item.groupLabel}
								<span class="shrink-0 text-xs text-muted-foreground">{item.groupLabel}</span>
							{/if}
						</li>
					{/each}
				</ul>
				{#if matches.length === 0}
					<p class="px-4 py-6 text-center text-sm text-muted-foreground" role="status">
						{i18n.t('palette.noResults', { query: query.trim() })}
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
