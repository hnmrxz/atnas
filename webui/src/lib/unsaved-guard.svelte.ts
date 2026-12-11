/**
 * The "unsaved changes" guard — one state machine for every surface that can be
 * closed with work in progress.
 *
 * ## The defect this replaces
 *
 * A surface with unsaved state has three different close paths and each one used
 * to be written separately: the X button called `close()`, the backdrop called
 * `close()`, and Escape was handled by whatever keydown listener the component
 * happened to install — usually the same `close()` with no question asked. So a
 * user who had typed ten lines of a config and pressed Escape lost them, while the
 * same user pressing the X button (in the good components) got a prompt. The
 * asymmetry is not a styling bug: it is that "should we ask?" lived at the call
 * sites instead of in one place.
 *
 * ## The rule
 *
 * The surface asks the guard, never `confirm()` directly:
 *
 * ```svelte
 * <script lang="ts">
 *   import { createUnsavedGuard } from '$lib/unsaved-guard.svelte';
 *   import { Drawer } from '$lib/components/ui/drawer';
 *
 *   let { open = $bindable(false), draft, onClose } = $props();
 *   const guard = createUnsavedGuard({
 *     id: 'app-config',
 *     dirty: () => draft !== savedDraft,
 *     close: () => { open = false; onClose?.(); }
 *   });
 *   $effect(() => () => guard.dispose());   // unmount must not leak a surface
 * </script>
 *
 * <Drawer bind:open title={…} onBeforeClose={() => guard.confirmClose()}>…</Drawer>
 * ```
 *
 * `onBeforeClose` is the unified primitives' veto hook (see `ui/drawer`,
 * `ui/popover`, `ui/context-menu`): returning `false` keeps the surface open. The
 * primitives call it from **every** close path — Escape, an outside press, the X
 * button, and bits-ui's own `onOpenChange(false)` — so Escape asks the same
 * question the X button asks. There is no second code path to keep in sync, which
 * is the whole point.
 *
 * `confirmClose()` answers without performing the close ("may I close now?"), so
 * the primitive stays the only thing that closes a clean surface. That is what
 * keeps it safe to ask twice within one close gesture (the primitive asks from its
 * Escape gate and again from `onOpenChange`). The exception is a "discard" answer:
 * the surface below the prompt is not closing itself, so the guard calls `close`.
 *
 * ## Escape while the question is being asked
 *
 * The prompt is the design-system `ConfirmDialog` (`$lib/confirm.svelte`), a
 * bits-ui modal dialog mounted once in the shell layout. Escape while it is open
 * closes *it* (`onOpenChange(false)` → `confirmRespond(false)`), i.e. it keeps
 * editing — it never reaches the surface underneath and never means "discard".
 * The guard also registers a `<id>:confirm` surface on the dismiss stack while the
 * prompt is up, so the stack tells the truth ("the drawer is not the Escape owner
 * right now") instead of relying on the primitive's layer order alone.
 *
 * ## Why the prompt is injectable
 *
 * `ask` exists so the decision logic can be exercised in the Node test
 * environment: the default is the real modal, and a test passes a deferred
 * promise. Everything else — when to ask, what resolves to what, what happens on
 * unmount — is the state machine this module owns and `unsaved-guard.test.ts`
 * covers.
 *
 * ## What the browser gate still owns
 *
 * vitest has no DOM, so this file proves *state*, not presentation: that Escape
 * reaches the drawer at all, that the prompt is announced, and that focus returns
 * to the editor are browser facts (see `smoke-desktop.mjs`).
 */

import { i18n } from '$lib/i18n/i18n.svelte';
import { confirm } from './confirm.svelte';
import { surfaceLease } from './dismiss-stack';

/** What the guard asks. Already-translated strings; labels are copy, not state. */
export interface UnsavedPrompt {
	title: string;
	message: string;
	/** The button that throws the work away. */
	discardLabel: string;
	/** The button that keeps editing. */
	keepLabel: string;
}

export interface UnsavedGuardOptions {
	/**
	 * Stable id of the owning surface. The prompt registers as `<id>:confirm` on
	 * the dismiss stack, so two guarded surfaces cannot address each other.
	 */
	id: string;
	/** True while closing would lose the operator's work. Read on every request. */
	dirty: () => boolean;
	/** Close the surface for real. Only called once the guard allows it. */
	close: () => void;
	/** Prompt title; defaults to the shared "Unsaved changes" copy. */
	title?: () => string;
	/** Prompt body; defaults to the shared copy. */
	message?: () => string;
	/** Label for "discard"; defaults to the shared copy. */
	discardLabel?: () => string;
	/** Label for "keep editing"; defaults to the shared copy. */
	keepLabel?: () => string;
	/** How to ask. Defaults to `confirm()` (the shell's modal dialog). */
	ask?: (prompt: UnsavedPrompt) => Promise<boolean>;
}

export interface UnsavedGuard {
	/** Whether closing right now would lose work. */
	readonly dirty: boolean;
	/** Whether the question is on screen. */
	readonly asking: boolean;
	/** The surface id the prompt registers under while asking. */
	readonly confirmId: string;
	/**
	 * The operator asked to close the surface (X, an outside press, Escape,
	 * `Ctrl/Cmd+W`).
	 *
	 * Returns `true` when the surface may close **now** — there was nothing to
	 * lose — and the caller performs the close. Returns `false` while the question
	 * is on screen (the surface must stay open), *or* when the operator has just
	 * answered "discard": in that case the guard already called `close` because
	 * nothing else would.
	 *
	 * The difference between the two `false` cases does not matter to a caller that
	 * only asks "may I close?" — both mean "do not close yourself right now". It
	 * matters for purity: a clean answer has no side effect, which is what makes
	 * this safe to call twice in one close gesture (the primitives ask from both
	 * their Escape gate and their `onOpenChange`, and only one of those is the
	 * close).
	 */
	confirmClose(): boolean;
	/** Programmatic "discard": close without asking (e.g. after a successful save). */
	discard(): void;
	/** Dismiss the question and keep the surface open. */
	cancel(): void;
	/**
	 * Unmount cleanup: drops the `<id>:confirm` registration so a leaked
	 * registration cannot swallow Escape. Idempotent.
	 */
	dispose(): void;
}

function defaultPrompt(options: UnsavedGuardOptions): UnsavedPrompt {
	return {
		title: options.title?.() ?? i18n.t('components.unsaved.title'),
		message: options.message?.() ?? i18n.t('components.unsaved.message'),
		discardLabel: options.discardLabel?.() ?? i18n.t('components.unsaved.discard'),
		keepLabel: options.keepLabel?.() ?? i18n.t('components.unsaved.keepEditing')
	};
}

function defaultAsk(prompt: UnsavedPrompt): Promise<boolean> {
	return confirm(prompt.title, prompt.message, {
		confirmLabel: prompt.discardLabel,
		cancelLabel: prompt.keepLabel
	});
}

export function createUnsavedGuard(options: UnsavedGuardOptions): UnsavedGuard {
	const confirmId = `${options.id}:confirm`;
	const lease = surfaceLease(confirmId, { kind: 'confirm' });
	const ask = options.ask ?? defaultAsk;
	let asking = $state(false);
	/** Set by `dispose()`: a promise settling after unmount must not "close" a surface that is gone. */
	let disposed = false;

	function settle(discard: boolean): void {
		asking = false;
		lease.sync(false);
		if (disposed) return;
		if (discard) options.close();
	}

	return {
		get dirty() {
			return options.dirty();
		},
		get asking() {
			return asking;
		},
		confirmId,
		confirmClose() {
			if (!options.dirty()) return true;
			// A second Escape while the question is up must not stack a second
			// prompt (the shell's confirm is a singleton and would resolve the first
			// one as "cancel", which reads as a stuck surface).
			if (asking) return false;
			asking = true;
			lease.sync(true);
			void ask(defaultPrompt(options)).then(settle);
			return false;
		},
		discard() {
			if (asking) lease.sync(false);
			asking = false;
			options.close();
		},
		cancel() {
			if (!asking) return;
			asking = false;
			lease.sync(false);
		},
		dispose() {
			disposed = true;
			asking = false;
			lease.dispose();
		}
	};
}
