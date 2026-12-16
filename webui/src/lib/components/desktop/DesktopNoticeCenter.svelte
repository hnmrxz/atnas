<script lang="ts">
	import { getContext, type Component } from 'svelte';
	import {
		ArchiveRestore,
		ChevronDown,
		Download,
		RefreshCw,
		ShieldAlert,
		TriangleAlert
	} from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import {
		SHELL_NOTICES_CONTEXT,
		shellNoticeTone,
		type ShellNoticeId,
		type ShellNoticesContext
	} from '$lib/shell-notices';
	import { Z } from '$lib/z';

	/**
	 * The desktop's notice indicator: ONE compact chip in the status strip, and a
	 * panel that lists the shell's persistent notices.
	 *
	 * ## Why the desktop does not paint the classic notice rows
	 *
	 * On a classic page the shell renders each notice as a full-width row under
	 * the top bar — it belongs to the document flow there. `+layout.svelte` used
	 * to render the same rows as a floating column at `bottom-28 right-3` on the
	 * desktop, which put two 48px amber cards on top of the wallpaper and the
	 * dock's own corner. A desktop should not open with warning cards over the
	 * work area, and hiding them is not an option either: the SSH password and the
	 * missing recovery backup are security/data-safety notices, not tips.
	 *
	 * So the desktop shows a count in the chrome it already has, and the notices
	 * themselves are one click away, each with its own action and its own
	 * dismissal. Dismissal is per notice and still persisted by the layout
	 * (`nasty:ssh_password_auth_dismissed`, `nasty:system_recovery_backup_dismissed:v1`,
	 * `nasty:boot_errors_dismissed`, the PWA install flag) — this component owns no
	 * state beyond "the panel is open".
	 *
	 * ## What it is not
	 *
	 * Not a dialog: no focus trap, no `aria-modal`, no backdrop. It is a labelled
	 * region opened by a real button and closed by that button or its own close
	 * button, exactly like the wallpaper picker and the launcher (DESKTOP.md §4.4:
	 * a surface with neither a trap nor an inert backdrop must not claim
	 * `role="dialog"`), and it registers nothing on the dismiss stack.
	 *
	 * The chip is a count, not a colour: the warning tone is carried by an icon
	 * AND the count text, so it survives a greyscale screenshot (WCAG 1.4.1).
	 */
	const notices = getContext<ShellNoticesContext | undefined>(SHELL_NOTICES_CONTEXT);

	const uid = $props.id();
	const panelId = `desktop-notices-${uid}`;

	const views = $derived(notices?.views ?? []);
	const tone = $derived(shellNoticeTone(views));

	let open = $state(false);

	/** R55: the chip root and the chip button, for outside-click and focus return. */
	let root: HTMLDivElement | null = $state(null);
	let chip: HTMLElement | null = $state(null);

	function onWindowPointerDown(event: PointerEvent): void {
		if (!open) return;
		const target = event.target as Node | null;
		if (root && target && !root.contains(target)) open = false;
	}

	// R57 (review SEC-1/R-9): Escape is handled on the ROOT element only (focus is
	// inside the panel), never on the window — a second document-level Escape
	// handler would bypass the single dismiss-stack arbiter.
	function onRootKeyUp(event: KeyboardEvent): void {
		if (!open || event.key !== 'Escape' || event.isComposing) return;
		open = false;
		chip?.focus();
	}

	// R57 (A7): if the list empties while open, reset the state so a later notice
	// does not pop the panel open by surprise.
	$effect(() => {
		if (views.length === 0 && open) open = false;
	});

	function onWindowFocusIn(event: FocusEvent): void {
		if (!open) return;
		const target = event.target as Node | null;
		if (root && target && !root.contains(target)) open = false;
	}

	/** One icon per notice id; the list itself decides which of them appear. */
	const ICONS: Record<ShellNoticeId, Component> = {
		install: Download,
		update: RefreshCw,
		'ssh-password-auth': ShieldAlert,
		'recovery-backup': ArchiveRestore,
		'boot-errors': TriangleAlert
	};

	function act(id: ShellNoticeId): void {
		notices?.act(id);
		open = false;
	}

	function dismiss(id: ShellNoticeId): void {
		notices?.dismiss(id);
		// The last dismissal collapses the panel: an empty panel would be a floating
		// box with nothing in it.
		if (views.length <= 1) open = false;
	}
</script>

<svelte:window onpointerdown={onWindowPointerDown}  onfocusin={onWindowFocusIn} />

{#if views.length > 0}
	<div class="relative" bind:this={root}>
		<Button
			bind:ref={chip}
			onkeyup={onRootKeyUp}
			variant="ghost-border"
			size="xs"
			data-desktop-notices
			data-desktop-notices-tone={tone}
			aria-expanded={open}
			aria-controls={panelId}
			aria-label={open ? i18n.t('desktop.noticesHide') : i18n.t('desktop.noticesShow')}
			onclick={() => (open = !open)}
		>
			{#if tone === 'warning'}
				<TriangleAlert size={13} class="text-warning-foreground" aria-hidden="true" />
			{:else}
				<Download size={13} aria-hidden="true" />
			{/if}
			<span class="tabular-nums">{i18n.t('desktop.noticesCount', { count: views.length })}</span>
			<ChevronDown size={12} aria-hidden="true" />
		</Button>

		{#if open}
			<!-- svelte-ignore a11y_no_noninteractive_element_interactions (Escape is scoped to this open panel; role=region is labelled) -->
			<div
				data-desktop-notices-panel
				id={panelId}
				role="region"
				aria-label={i18n.t('desktop.noticesTitle')}
				onkeyup={onRootKeyUp}
				class="{Z.popover} fixed bottom-20 right-4 max-h-[min(45vh,calc(100dvh-9rem))] w-[22rem] max-w-[calc(100vw-1.5rem)] overflow-y-auto overscroll-contain rounded-lg border border-border v3-overlay p-2 shadow-[var(--raised-shadow)]"
			>
				<div class="mb-1.5 flex items-center justify-between gap-2 px-1">
					<h2 class="text-xs font-semibold">{i18n.t('desktop.noticesTitle')}</h2>
					<Button variant="ghost" size="xs" onclick={() => (open = false)}>
						{i18n.t('common.close')}
					</Button>
				</div>
				<ul class="space-y-1">
					{#each views as view (view.id)}
						{@const Icon = ICONS[view.id]}
						<li
							data-shell-notice-row={view.id}
							class="flex items-start gap-2 rounded-md border border-border/70 bg-card px-2 py-1.5"
						>
							<Icon
								size={14}
								class={view.tone === 'warning' ? 'mt-0.5 shrink-0 text-warning-foreground' : 'mt-0.5 shrink-0 text-muted-foreground'}
								aria-hidden="true"
							/>
							<div class="min-w-0 flex-1">
								<p class="text-xs leading-snug text-foreground">
									{i18n.t(view.textKey, view.textParams)}
								</p>
								<div class="mt-1 flex flex-wrap items-center gap-1">
									{#if view.actionKey}
										<Button
											variant="outline"
											size="xs"
											data-desktop-notice-action={view.id}
											onclick={() => act(view.id)}
										>
											{i18n.t(view.actionKey)}
										</Button>
									{/if}
									{#if view.dismissible}
										<Button
											variant="ghost"
											size="xs"
											data-desktop-notice-dismiss={view.id}
											onclick={() => dismiss(view.id)}
										>
											{i18n.t(view.dismissKey)}
										</Button>
									{/if}
								</div>
							</div>
						</li>
					{/each}
				</ul>
			</div>
		{/if}
	</div>
{/if}
